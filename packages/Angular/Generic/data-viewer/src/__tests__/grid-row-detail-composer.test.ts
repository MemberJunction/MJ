// @vitest-environment jsdom
import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RunView, type IMetadataProvider } from '@memberjunction/core';
import type { IDatasetSchema } from '@memberjunction/display-core';
import {
  GridRowDetailComposerComponent,
  MJDataViewerComponent,
  MJ_DATA_VIEWER_COMPONENT_TOKEN,
  type DetailOpenRecordEvent,
} from '../public-api';

const CATEGORY_SCHEMA: IDatasetSchema = {
  Name: 'MJ: Query Categories',
  DisplayName: 'Query Categories',
  KeyFields: ['ID'],
  Fields: [
    { Name: 'ID', DisplayName: 'ID', DataType: 'uuid', IsKey: true },
    { Name: 'Name', DisplayName: 'Name', DataType: 'string', SemanticRole: 'title' },
    { Name: 'Status', DisplayName: 'Status', DataType: 'string', SemanticRole: 'status' },
    { Name: 'ParentID', DisplayName: 'Parent', DataType: 'uuid' },
  ],
};

describe('GridRowDetailComposerComponent & L2A Master-Detail', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    TestBed.resetTestingModule();
  });

  it('renders record-overview panel with formatted fields and emits OpenRecordRequested', () => {
    TestBed.configureTestingModule({
      imports: [GridRowDetailComposerComponent],
    });
    const fixture = TestBed.createComponent(GridRowDetailComposerComponent);
    const comp = fixture.componentInstance;

    const opened: DetailOpenRecordEvent[] = [];
    comp.OpenRecordRequested.subscribe((ev) => opened.push(ev));

    comp.Schema = CATEGORY_SCHEMA;
    comp.RowKey = '11111111-1111-1111-1111-111111111111';
    comp.Record = {
      ID: '11111111-1111-1111-1111-111111111111',
      Name: 'Executive Analytics',
      Status: 'Active',
    };
    comp.MasterDetail = {
      enabled: true,
      panels: [
        {
          id: 'overview',
          type: 'record-overview',
          title: 'Category Summary',
          columns: 2,
          showOpenRecordButton: true,
          mode: 'form-section',
        },
      ],
    };
    fixture.detectChanges();

    const el = fixture.nativeElement as HTMLElement;
    expect(el.textContent).toContain('Category Summary');
    expect(el.textContent).toContain('Executive Analytics');
    expect(el.querySelector('.mj-detail-status-pill')?.textContent).toContain('Active');
    expect(el.querySelector('.mj-detail-overview-grid.cols-2.mode-form-section')).not.toBeNull();

    const openBtn = el.querySelector<HTMLButtonElement>('[data-testid="detail-open-record-btn"]');
    expect(openBtn).not.toBeNull();
    openBtn!.click();
    expect(opened).toHaveLength(1);
    expect(opened[0]?.RowKey).toBe('11111111-1111-1111-1111-111111111111');
  });

  it('enforces entity-scoped UUID cycle guard, max-depth limit, and non-throwing invalid-config state', async () => {
    TestBed.configureTestingModule({
      imports: [GridRowDetailComposerComponent],
      providers: [{ provide: MJ_DATA_VIEWER_COMPONENT_TOKEN, useValue: MJDataViewerComponent }],
    });
    const fixture = TestBed.createComponent(GridRowDetailComposerComponent);
    const comp = fixture.componentInstance;

    const upperId = 'A1B2C3D4-E5F6-7890-ABCD-EF1234567890';
    comp.Schema = CATEGORY_SCHEMA;
    comp.Record = { ID: upperId.toLowerCase(), Name: 'Looping Node' };
    comp.RowKey = upperId.toLowerCase();
    comp.AncestorKeys = [`mj: query categories::${upperId}`];
    comp.MasterDetail = {
      enabled: true,
      maxDepth: 5,
      panels: [{ id: 'tree', type: 'self-hierarchy', parentKeyField: 'ParentID' }],
    };
    fixture.detectChanges();

    const el = fixture.nativeElement as HTMLElement;
    expect(el.querySelector('[data-testid="detail-cycle-guard"]')).not.toBeNull();

    // Test max-depth guard with non-cyclic key
    comp.AncestorKeys = ['mj: query categories::k1', 'mj: query categories::k2'];
    comp.RowKey = 'k3';
    comp.MasterDetail = {
      enabled: true,
      maxDepth: 2,
      panels: [{ id: 'tree', type: 'self-hierarchy', parentKeyField: 'ParentID' }],
    };
    await Promise.resolve();
    fixture.detectChanges();
    expect(el.querySelector('[data-testid="detail-depth-guard"]')).not.toBeNull();

    // Test bad identifier renders invalid-config state box instead of throwing
    comp.AncestorKeys = [];
    comp.RowKey = 'k4';
    comp.Record = { ID: 'k4', Name: 'Bad Panel' };
    comp.MasterDetail = {
      enabled: true,
      panels: [{ id: 'bad', type: 'related-view', relatedEntityName: 'MJ: Queries', foreignKeyField: 'Bad; DROP' }],
    };
    await Promise.resolve();
    fixture.detectChanges();
    expect(el.querySelector('[data-testid="detail-invalid-config"]')).not.toBeNull();
  });

  it('skips RunView and displays unavailable notice when MJ_DATA_VIEWER_COMPONENT_TOKEN is missing', async () => {
    const runViewSpy = vi.fn();
    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
      RunView: runViewSpy,
    } as unknown as RunView);

    TestBed.configureTestingModule({
      imports: [GridRowDetailComposerComponent],
    });
    const fixture = TestBed.createComponent(GridRowDetailComposerComponent);
    const comp = fixture.componentInstance;
    comp.Schema = CATEGORY_SCHEMA;
    comp.RowKey = 'cat-1';
    comp.Record = { ID: 'cat-1', Name: 'Finance' };
    comp.MasterDetail = {
      enabled: true,
      panels: [{ id: 'tree', type: 'self-hierarchy', parentKeyField: 'ParentID' }],
    };
    fixture.detectChanges();
    await Promise.resolve();

    expect(runViewSpy).not.toHaveBeenCalled();
    expect(fixture.nativeElement.querySelector('[data-testid="detail-viewer-unavailable"]')).not.toBeNull();
  });

  it('coalesces setter updates into a single cross-platform PlatformSQL RunView and mounts real nested MJDataViewerComponent', async () => {
    const runViewSpy = vi.fn().mockResolvedValue({
      Success: true,
      Results: [{ ID: 'q-1', Name: 'Revenue Query' }],
    });
    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
      RunView: runViewSpy,
    } as unknown as RunView);

    const fakeProvider = {
      EntityByName: vi.fn().mockReturnValue(undefined),
      CurrentUser: undefined,
    } as unknown as IMetadataProvider;

    TestBed.configureTestingModule({
      imports: [GridRowDetailComposerComponent, MJDataViewerComponent],
      providers: [{ provide: MJ_DATA_VIEWER_COMPONENT_TOKEN, useValue: MJDataViewerComponent }],
    });
    const fixture = TestBed.createComponent(GridRowDetailComposerComponent);
    const comp = fixture.componentInstance;
    comp.Provider = fakeProvider;
    comp.Schema = CATEGORY_SCHEMA;
    comp.RowKey = 'cat-1';
    comp.Record = { ID: 'cat-1', Name: 'Finance' };
    comp.MasterDetail = {
      enabled: true,
      layout: 'stacked',
      panels: [
        {
          id: 'queries',
          type: 'related-view',
          title: 'Queries',
          relatedEntityName: 'MJ: Queries',
          foreignKeyField: 'CategoryID',
          viewType: 'Grid',
        },
      ],
    };
    fixture.detectChanges();

    await vi.waitFor(() => expect(runViewSpy).toHaveBeenCalledTimes(1));
    expect(runViewSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        EntityName: 'MJ: Queries',
        ExtraFilter: {
          default: "[CategoryID] = 'cat-1'",
          sqlserver: "[CategoryID] = 'cat-1'",
          postgresql: `"CategoryID" = 'cat-1'`,
        },
        ResultType: 'simple',
      }),
    );

    // Re-passing an equivalent MasterDetail object reference must NOT re-query
    comp.MasterDetail = {
      enabled: true,
      layout: 'stacked',
      panels: [
        {
          id: 'queries',
          type: 'related-view',
          title: 'Queries',
          relatedEntityName: 'MJ: Queries',
          foreignKeyField: 'CategoryID',
          viewType: 'Grid',
        },
      ],
    };
    await Promise.resolve();
    fixture.detectChanges();
    expect(runViewSpy).toHaveBeenCalledTimes(1);

    // Real nested <mj-data-viewer> mounted cleanly without NG0303 input errors
    expect(fixture.nativeElement.querySelector('mj-data-viewer')).not.toBeNull();
  });

  it('stamps passive L2A Layer X-Ray attributes on <mj-data-viewer>', () => {
    TestBed.configureTestingModule({
      imports: [MJDataViewerComponent],
    });
    const fixture = TestBed.createComponent(MJDataViewerComponent);
    fixture.detectChanges();
    const hostEl = fixture.nativeElement as HTMLElement;
    expect(hostEl.getAttribute('data-mj-ui-layer')).toBe('L2A');
    expect(hostEl.getAttribute('data-mj-ui-name')).toBe('mj-data-viewer');
  });
});
