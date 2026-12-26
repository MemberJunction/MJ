import '@angular/compiler';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { runInInjectionContext, Injector, ChangeDetectorRef } from '@angular/core';
import { NavigationService } from '@memberjunction/ng-shared';
import { CompositeKey, EntityInfo, EntityRecordNameResult, type IMetadataProvider, type EntityRecordNameInput } from '@memberjunction/core';
import type { CellClickedEvent, RowClickedEvent } from 'ag-grid-community';
import { PSPredictionsGridComponent, type PredictionGridRow } from '../PredictiveStudio/components/ps-predictions-grid.component';
import { PredictiveStudioScoreHistoryService } from '../PredictiveStudio/predictive-studio-score-history.service';

describe('PSPredictionsGridComponent - Record Column & Lazy Viewport Lookup', () => {
  let component: PSPredictionsGridComponent;

  beforeEach(() => {
    const mockInjector = Injector.create({
      providers: [
        { provide: ChangeDetectorRef, useValue: { markForCheck: vi.fn(), detectChanges: vi.fn() } },
        { provide: NavigationService, useValue: { OpenEntityRecord: vi.fn() } },
        { provide: PredictiveStudioScoreHistoryService, useValue: { LoadRecordScoreHistory: vi.fn() } },
      ],
    });

    runInInjectionContext(mockInjector, () => {
      component = new PSPredictionsGridComponent();
    });

    component.SetupColumnDefs();
  });

  it('sets the record column header strictly to "Record" without hardcoded "Member"', () => {
    const recordCol = component.ColumnDefs.find((col) => col.field === 'recordName');
    expect(recordCol).toBeDefined();
    expect(recordCol?.headerName).toBe('Record');
  });

  it('renders record link with open-in-explorer icon and data-action="open-record"', () => {
    const recordCol = component.ColumnDefs.find((col) => col.field === 'recordName');
    expect(recordCol?.cellRenderer).toBeDefined();

    const mockRow: PredictionGridRow = {
      recordId: 'rec-uuid-1234',
      recordName: 'Anneke Bergman',
      score: 0.88,
      scoreFormatted: '88.0%',
      riskPct: 12,
      band: 'low',
      class: 'Renewed',
      drivers: [],
      status: 'Succeeded',
      scoredAtDate: new Date('2026-09-19T12:00:00Z'),
    };

    const renderedHtml = (recordCol!.cellRenderer as (params: { data: PredictionGridRow }) => string)({
      data: mockRow,
    });

    expect(renderedHtml).toContain('pg-record-link');
    expect(renderedHtml).toContain('data-action="open-record"');
    expect(renderedHtml).toContain('fa-arrow-up-right-from-square');
    expect(renderedHtml).toContain('Anneke Bergman');
    expect(renderedHtml).toContain('rec-uuid-1234');
  });

  it('falls back to recordId when recordName is not yet resolved', () => {
    const recordCol = component.ColumnDefs.find((col) => col.field === 'recordName');
    const mockRow: PredictionGridRow = {
      recordId: 'rec-uuid-9999',
      recordName: 'rec-uuid-9999',
      score: 0.25,
      scoreFormatted: '25.0%',
      riskPct: 75,
      band: 'high',
      class: 'Lapsed',
      drivers: [],
      status: 'Succeeded',
      scoredAtDate: null,
    };

    const renderedHtml = (recordCol!.cellRenderer as (params: { data: PredictionGridRow }) => string)({
      data: mockRow,
    });

    expect(renderedHtml).toContain('rec-uuid-9999');
    expect(renderedHtml).not.toContain('pg-record-id ps-mono');
  });

  it('lazily queries GetEntityRecordNames ONLY for visible uncached rows', async () => {
    const mockEntity: Partial<EntityInfo> = {
      Name: 'MoreCheese: Membership Periods',
      FirstPrimaryKey: { Name: 'ID' } as unknown as EntityInfo['FirstPrimaryKey'],
      PrimaryKeys: [{ Name: 'ID' }] as unknown as EntityInfo['PrimaryKeys'],
    };

    const mockGetEntityRecordNames = vi.fn().mockImplementation(
      async (inputs: EntityRecordNameInput[]): Promise<EntityRecordNameResult[]> => {
        return inputs.map((inp) => ({
          Success: true,
          Status: 'Success',
          CompositeKey: inp.CompositeKey,
          EntityName: inp.EntityName,
          RecordName: `Member for ${inp.CompositeKey.GetValueByIndex(0)}`,
        }));
      },
    );

    const mockProvider = {
      EntityByName: vi.fn().mockReturnValue(mockEntity),
      GetEntityRecordNames: mockGetEntityRecordNames,
      CurrentUser: undefined,
    } as unknown as IMetadataProvider;

    Object.defineProperty(component, 'ProviderToUse', { get: () => mockProvider });
    component.ResolvedEntityName = 'MoreCheese: Membership Periods';

    const visibleRows: PredictionGridRow[] = [
      {
        recordId: 'uuid-1',
        recordName: '',
        score: 0.9,
        scoreFormatted: '90%',
        riskPct: 10,
        band: 'low',
        class: null,
        drivers: [],
        status: 'Succeeded',
        scoredAtDate: null,
      },
      {
        recordId: 'uuid-2',
        recordName: '',
        score: 0.4,
        scoreFormatted: '40%',
        riskPct: 60,
        band: 'medium',
        class: null,
        drivers: [],
        status: 'Succeeded',
        scoredAtDate: null,
      },
    ];

    const mockGridApi = {
      getRenderedNodes: vi.fn().mockReturnValue([
        { data: visibleRows[0] },
        { data: visibleRows[1] },
      ]),
      refreshCells: vi.fn(),
    };

    (component as unknown as { gridApi: unknown }).gridApi = mockGridApi;
    component.AllRows = [...visibleRows];

    // Execute lazy resolution
    await (component as unknown as { resolveVisibleRecordNames: () => Promise<void> }).resolveVisibleRecordNames();

    expect(mockGetEntityRecordNames).toHaveBeenCalledTimes(1);
    const calledInputs = mockGetEntityRecordNames.mock.calls[0][0] as EntityRecordNameInput[];
    expect(calledInputs.length).toBe(2);
    expect(calledInputs[0].EntityName).toBe('MoreCheese: Membership Periods');
    expect(calledInputs[0].CompositeKey.GetValueByIndex(0)).toBe('uuid-1');
    expect(calledInputs[1].CompositeKey.GetValueByIndex(0)).toBe('uuid-2');

    // Verify rows updated
    expect(visibleRows[0].recordName).toBe('Member for uuid-1');
    expect(visibleRows[1].recordName).toBe('Member for uuid-2');

    // Second call: already resolved in this load, no additional server calls
    await (component as unknown as { resolveVisibleRecordNames: () => Promise<void> }).resolveVisibleRecordNames();
    expect(mockGetEntityRecordNames).toHaveBeenCalledTimes(1);
  });

  function setupGridForRecordLookups(options: {
    cachedNames?: Record<string, string>;
    responder: (inputs: EntityRecordNameInput[]) => Promise<EntityRecordNameResult[]>;
  }): {
    rows: PredictionGridRow[];
    getCachedRecordNameOnlyIfCached: ReturnType<typeof vi.fn>;
    getEntityRecordNames: ReturnType<typeof vi.fn>;
    refreshCells: ReturnType<typeof vi.fn>;
    resolveVisible: () => Promise<void>;
    renderCell: (row: PredictionGridRow) => string;
  } {
    const entity = new EntityInfo({
      ID: 'e-members',
      Name: 'Members',
      EntityFields: [
        { ID: 'f-id', Name: 'ID', Sequence: 1, IsPrimaryKey: true },
        { ID: 'f-name', Name: 'Name', Sequence: 2, IsNameField: true },
      ],
    });
    const cacheStore = new Map<string, string>(Object.entries(options.cachedNames ?? {}));
    const getCachedRecordNameOnlyIfCached = vi.fn((_entityName: string, ck: CompositeKey) => cacheStore.get(ck.GetValueByIndex(0)));
    const getEntityRecordNames = vi.fn(async (inputs: EntityRecordNameInput[]) => {
      const results = await options.responder(inputs);
      for (const r of results) {
        if (r.Success && r.RecordName) {
          cacheStore.set(r.CompositeKey.GetValueByIndex(0), r.RecordName);
        }
      }
      return results;
    });

    const provider = {
      EntityByName: vi.fn((name: string) => (name === 'Members' ? entity : undefined)),
      GetCachedRecordNameOnlyIfCached: getCachedRecordNameOnlyIfCached,
      GetEntityRecordNames: getEntityRecordNames,
      CurrentUser: undefined,
    } as unknown as IMetadataProvider;
    Object.defineProperty(component, 'ProviderToUse', { get: () => provider });
    component.ResolvedEntityName = 'Members';

    const rows: PredictionGridRow[] = [
      { recordId: 'k-1', recordName: '', score: 0.9, scoreFormatted: '90%', riskPct: 10, band: 'low', class: null, drivers: [], status: 'High', scoredAtDate: null },
      { recordId: 'k-2', recordName: '', score: 0.5, scoreFormatted: '50%', riskPct: 50, band: 'medium', class: null, drivers: [], status: 'Medium', scoredAtDate: null },
      { recordId: 'k-3', recordName: '', score: 0.2, scoreFormatted: '20%', riskPct: 80, band: 'high', class: null, drivers: [], status: 'High', scoredAtDate: null },
    ];
    const refreshCells = vi.fn();
    (component as unknown as { gridApi: unknown }).gridApi = {
      getRenderedNodes: vi.fn(() => rows.map((data) => ({ data }))),
      refreshCells,
    };
    component.AllRows = rows;
    const recordCol = component.ColumnDefs.find((c) => c.field === 'recordName');

    return {
      rows,
      getCachedRecordNameOnlyIfCached,
      getEntityRecordNames,
      refreshCells,
      resolveVisible: () => (component as unknown as { resolveVisibleRecordNames: () => Promise<void> }).resolveVisibleRecordNames(),
      renderCell: (row: PredictionGridRow) => (recordCol!.cellRenderer as (p: { data: PredictionGridRow }) => string)({ data: row }),
    };
  }

  it('redraws the rows a reload put in place of those the lookup began with', async () => {
    let answer: (() => void) | undefined;
    const { rows, refreshCells, resolveVisible } = setupGridForRecordLookups({
      responder: (inputs) => new Promise((resolve) => {
        answer = () => resolve(inputs.map((i) => ({ EntityName: i.EntityName, CompositeKey: i.CompositeKey, Success: true, Status: 'Success', RecordName: 'Ada' })));
      }),
    });
    const lookup = resolveVisible();
    const reloaded = { data: { ...rows[0], recordName: '' } };
    component.AllRows = [reloaded.data];
    (component as unknown as { gridApi: { getRenderedNodes: () => unknown[] } }).gridApi.getRenderedNodes = () => [reloaded];
    answer?.();
    await lookup;

    expect(reloaded.data.recordName).toBe('Ada');
    expect(refreshCells.mock.calls.flatMap(([p]) => (p as { rowNodes: unknown[] }).rowNodes)).toContain(reloaded);
  });

  it('uses the provider cache with no local recordNameCache Map', async () => {
    expect('recordNameCache' in component).toBe(false);

    const harness = setupGridForRecordLookups({
      cachedNames: { 'k-1': 'Cached Ada' },
      responder: async (inputs) =>
        inputs.map((inp) => ({
          EntityName: inp.EntityName,
          CompositeKey: inp.CompositeKey,
          Success: true,
          Status: 'Success',
          RecordName: `Fetched ${inp.CompositeKey.GetValueByIndex(0)}`,
        })),
    });

    // Cell renderer reads directly from provider cache even before async batch runs
    const preRenderHtml = harness.renderCell(harness.rows[0]);
    expect(preRenderHtml).toContain('Cached Ada');
    expect(harness.getCachedRecordNameOnlyIfCached).toHaveBeenCalled();

    await harness.resolveVisible();

    // k-1 came from provider cache, so only k-2 and k-3 were fetched
    expect(harness.getEntityRecordNames).toHaveBeenCalledTimes(1);
    const fetchedIds = (harness.getEntityRecordNames.mock.calls[0][0] as EntityRecordNameInput[]).map((i) => i.CompositeKey.GetValueByIndex(0));
    expect(fetchedIds).toEqual(['k-2', 'k-3']);
    expect(harness.rows.map((r) => r.recordName)).toEqual(['Cached Ada', 'Fetched k-2', 'Fetched k-3']);

    // Simulate reload resetting per-load sets and row names: provider cache still serves all three with zero network calls
    (component as unknown as { resetRunState: () => void }).resetRunState();
    for (const r of harness.rows) r.recordName = '';
    component.AllRows = harness.rows;
    await harness.resolveVisible();
    expect(harness.getEntityRecordNames).toHaveBeenCalledTimes(1);
    expect(harness.rows.map((r) => r.recordName)).toEqual(['Cached Ada', 'Fetched k-2', 'Fetched k-3']);
  });

  it('does not seed recordName with the record ID in toGridRow or on failed/empty lookups', async () => {
    const toGridRow = (component as unknown as { toGridRow: (r: unknown, d: undefined) => PredictionGridRow }).toGridRow.bind(component);
    const created = toGridRow({ RecordID: 'id-only-123', Score: 0.8, RiskPct: 20, Band: 'low', Status: 'Low risk', BadgeColor: 'green', Class: null, Drivers: [] }, undefined);
    expect(created.recordId).toBe('id-only-123');
    expect(created.recordName).toBe('');

    const harness = setupGridForRecordLookups({
      responder: async (inputs) =>
        inputs.map((inp) => ({
          EntityName: inp.EntityName,
          CompositeKey: inp.CompositeKey,
          Success: false,
          Status: inp.CompositeKey.GetValueByIndex(0) === 'k-1' ? EntityRecordNameResult.ErrorStatus : 'NotFound',
        })),
    });

    await harness.resolveVisible();
    expect(harness.rows[0].recordName).toBe('');
    expect(harness.rows[1].recordName).toBe('');
  });

  it('distinguishes failed lookups (retryable, uncached) from non-failure empty lookups (shows key, not retried)', async () => {
    const harness = setupGridForRecordLookups({
      responder: async (inputs) =>
        inputs.map((inp) => {
          const id = inp.CompositeKey.GetValueByIndex(0);
          if (id === 'k-1') return { EntityName: inp.EntityName, CompositeKey: inp.CompositeKey, Success: false, Status: EntityRecordNameResult.ErrorStatus };
          if (id === 'k-2') return { EntityName: inp.EntityName, CompositeKey: inp.CompositeKey, Success: false, Status: 'NotFound' };
          return { EntityName: inp.EntityName, CompositeKey: inp.CompositeKey, Success: true, Status: 'Success', RecordName: 'Grace Hopper' };
        }),
    });

    await harness.resolveVisible();

    const failedHtml = harness.renderCell(harness.rows[0]);
    expect(failedHtml).toContain('data-action="retry-record-name"');
    expect(failedHtml).toContain('aria-label="Retry loading record name for k-1"');
    expect(failedHtml).toContain('role="status"');
    expect(failedHtml).toContain('Name lookup failed');

    const emptyHtml = harness.renderCell(harness.rows[1]);
    expect(emptyHtml).toContain('k-2');
    expect(emptyHtml).not.toContain('data-action="retry-record-name"');
    expect(emptyHtml).not.toContain('Name lookup failed');

    const okHtml = harness.renderCell(harness.rows[2]);
    expect(okHtml).toContain('Grace Hopper');
    expect(okHtml).not.toContain('data-action="retry-record-name"');

    // Next scroll retries ONLY k-1 (failed), never k-2 (NotFound) or k-3 (resolved)
    await harness.resolveVisible();
    expect(harness.getEntityRecordNames).toHaveBeenCalledTimes(2);
    const retriedIds = (harness.getEntityRecordNames.mock.calls[1][0] as EntityRecordNameInput[]).map((i) => i.CompositeKey.GetValueByIndex(0));
    expect(retriedIds).toEqual(['k-1']);
  });

  it('stops retrying on its own after 3 retries, but keeps saying the lookup failed and lets the user retry', async () => {
    let failing = true;
    const harness = setupGridForRecordLookups({
      responder: async (inputs) =>
        inputs.map((inp) =>
          failing
            ? { EntityName: inp.EntityName, CompositeKey: inp.CompositeKey, Success: false, Status: EntityRecordNameResult.ErrorStatus }
            : { EntityName: inp.EntityName, CompositeKey: inp.CompositeKey, Success: true, Status: 'Success', RecordName: 'Ada Lovelace' },
        ),
    });

    // The first lookup and 3 automatic retries; scrolling and reloading after that ask no more.
    for (let i = 0; i < 6; i++) {
      await harness.resolveVisible();
    }
    (component as unknown as { resetRunState: () => void }).resetRunState();
    component.AllRows = harness.rows;
    await harness.resolveVisible();
    expect(harness.getEntityRecordNames).toHaveBeenCalledTimes(4);

    // The failure is never passed off as a record with no name.
    const html = harness.renderCell(harness.rows[0]);
    expect(html).toContain('Name lookup failed');
    expect(html).toContain('data-action="retry-record-name"');

    // The user may retry as often as they like.
    await component.RetryRecordName(harness.rows[0]);
    expect(harness.getEntityRecordNames).toHaveBeenCalledTimes(5);
    expect(harness.renderCell(harness.rows[0])).toContain('data-action="retry-record-name"');
    failing = false;
    await component.RetryRecordName(harness.rows[0]);
    expect(harness.rows[0].recordName).toBe('Ada Lovelace');
    expect(harness.renderCell(harness.rows[0])).not.toContain('data-action="retry-record-name"');
  });

  it('treats a thrown GetEntityRecordNames call as a retryable lookup failure and routes retry button clicks without opening the drawer', async () => {
    let shouldThrow = true;
    const harness = setupGridForRecordLookups({
      responder: async (inputs) => {
        if (shouldThrow) throw new Error('network down');
        return inputs.map((inp) => ({
          EntityName: inp.EntityName,
          CompositeKey: inp.CompositeKey,
          Success: true,
          Status: 'Success',
          RecordName: `Recovered ${inp.CompositeKey.GetValueByIndex(0)}`,
        }));
      },
    });

    await harness.resolveVisible();
    expect(harness.renderCell(harness.rows[0])).toContain('data-action="retry-record-name"');

    shouldThrow = false;
    const retryTarget: Pick<HTMLElement, 'closest'> = {
      closest: (sel: string) => (sel === '[data-action="retry-record-name"]' ? retryTarget as HTMLElement : null),
    };
    const fakeEvent = { target: retryTarget } as unknown as Event;
    const openDetailSpy = vi.spyOn(component, 'OpenDetail');
    const rowClickEvent: Pick<RowClickedEvent<PredictionGridRow>, 'event' | 'data'> = { event: fakeEvent, data: harness.rows[0] };
    component.OnRowClicked(rowClickEvent as RowClickedEvent<PredictionGridRow>);
    expect(openDetailSpy).not.toHaveBeenCalled();

    const cellClickEvent: Pick<CellClickedEvent<PredictionGridRow>, 'event' | 'data'> = { event: fakeEvent, data: harness.rows[0] };
    component.OnCellClicked(cellClickEvent as CellClickedEvent<PredictionGridRow>);
    await new Promise((r) => setTimeout(r, 0));

    expect(harness.rows[0].recordName).toBe('Recovered k-1');
    expect(harness.renderCell(harness.rows[0])).not.toContain('data-action="retry-record-name"');
  });
});
