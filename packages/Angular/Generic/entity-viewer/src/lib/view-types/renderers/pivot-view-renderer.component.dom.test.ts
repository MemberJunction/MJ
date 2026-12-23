import { beforeEach, describe, expect, it, vi } from 'vitest';
import { By } from '@angular/platform-browser';
import { ComponentFixture } from '@angular/core/testing';
import { EntityInfo, IMetadataProvider, UserInfo } from '@memberjunction/core';
import { UserInfoEngine } from '@memberjunction/core-entities';
import { MJDropdownComponent, MJSplitPaneComponent } from '@memberjunction/ng-ui-components';
import { Capture, Query, QueryAll, RenderComponentFixture } from '@memberjunction/ng-test-utils';
import { EntityViewerModule } from '../../../module';
import { AfterRowClickEventArgs } from '../../entity-data-grid/events/grid-events';
import { PivotViewConfig } from './pivot-view-prop-sheet.component';
import { PivotDrilldownFilterRequest, PivotViewRendererComponent } from './pivot-view-renderer.component';

function buildSalesEntity(hideSecretField = false): EntityInfo {
  const entity = new EntityInfo({
    ID: 'E0000102-0000-0000-0000-000000000102',
    Name: 'Orders',
    Status: 'Active',
    BaseTable: 'Order',
    BaseView: 'vwOrders',
    Fields: [
      { ID: 'F1', Name: 'ID', Type: 'uniqueidentifier', AllowsNull: false, IsPrimaryKey: true },
      { ID: 'F2', Name: 'Region', Type: 'nvarchar', Length: 50, AllowsNull: false, Sequence: 1 },
      { ID: 'F3', Name: 'Quarter', Type: 'nvarchar', Length: 20, AllowsNull: false, Sequence: 2 },
      { ID: 'F4', Name: 'Revenue', Type: 'decimal', AllowsNull: false, Sequence: 3 },
    ],
  });

  if (hideSecretField) {
    entity.EnableFieldLevelSecurity = true;
    vi.spyOn(entity, 'GetDeniedReadFields').mockReturnValue(new Set(['revenue']));
  }

  return entity;
}

const ORDER_RECORDS = [
  { ID: 'o1', Region: 'West', Quarter: 'Q1', Revenue: 100 },
  { ID: 'o2', Region: 'West', Quarter: 'Q2', Revenue: 250 },
  { ID: 'o3', Region: 'East', Quarter: 'Q1', Revenue: 400 },
];

function renderPivot(
  config: PivotViewConfig = {
    rowFields: ['Region'],
    columnFields: ['Quarter'],
    values: [{ field: 'Revenue', op: 'sum', label: 'Sum(Revenue)' }],
  },
  entity = buildSalesEntity(),
  provider?: IMetadataProvider
): ComponentFixture<PivotViewRendererComponent> {
  return RenderComponentFixture(PivotViewRendererComponent, {
    imports: [EntityViewerModule],
    setup: (instance, ref) => {
      if (provider) {
        ref.setInput('Provider', provider);
      }
      ref.setInput('entity', entity);
      ref.setInput('records', ORDER_RECORDS);
      ref.setInput('config', config);
    },
  });
}

describe('PivotViewRendererComponent (DOM)', () => {
  beforeEach(() => {
    const store = new Map<string, string>();
    const mockEngine = Object.create(UserInfoEngine.prototype) as UserInfoEngine;
    mockEngine.GetSetting = (k: string) => store.get(k);
    mockEngine.SetSettingDebounced = (k: string, v: string) => {
      store.set(k, v);
    };
    vi.spyOn(UserInfoEngine, 'Instance', 'get').mockReturnValue(mockEngine);
  });

  it('renders 2D matrix rows, column headers, row totals, and grand total', () => {
    const fixture = renderPivot();
    const table = Query(fixture, '[data-testid="pivot-matrix-table"]');
    expect(table).not.toBeNull();

    const rowLabels = QueryAll(fixture, 'tbody .pivot-row-label').map((el) => el.textContent?.trim());
    expect(rowLabels).toEqual(['East', 'West']);

    const grandTotalText = Query(fixture, '.pivot-grand-total-cell')?.textContent?.trim();
    expect(grandTotalText).toBe('750');
  });

  it('formats independent currency measures and grand totals using the live metric settings', () => {
    const fixture = renderPivot({
      rowFields: ['Region'],
      columnFields: ['Quarter'],
      values: [
        { field: 'Revenue', op: 'sum', format: 'currency', currencyCode: 'EUR', decimals: 2 },
        { field: 'Revenue', op: 'sum', format: 'currency', currencyCode: '$', decimals: 0 },
      ],
    });
    const texts = (selector: string) => QueryAll(fixture, selector).map(cell => cell.textContent?.trim());
    expect(texts('.pivot-data-cell').slice(0, 2)).toEqual(['€400.00', '$400']);
    expect(texts('.pivot-grand-total-cell')).toEqual(['€750.00', '$750']);
  });

  it('selects every metric in the active cell and preserves the fallback tab without searching rows per metric', () => {
    const fixture = renderPivot({
      rowFields: ['Region'],
      columnFields: ['Quarter'],
      values: [{ field: 'Revenue', op: 'sum' }, { field: 'Revenue', op: 'avg' }],
    });
    const component = fixture.componentInstance;
    const cells = () => QueryAll(fixture, '.pivot-data-cell');
    const selected = () => cells().map(cell => cell.classList.contains('selected'));
    expect(selected()).toEqual(Array(8).fill(false));
    (cells()[0] as HTMLElement).click();
    fixture.detectChanges();
    expect(selected()).toEqual([true, true, false, false, false, false, false, false]);
    expect(component.DrilldownTabs[0].id).toBe('quarter=q1&region=east');
    const { Rows, ColumnKeys } = component.Projection;
    expect(component.IsCellSelected(Rows[0].Key, ColumnKeys[0])).toBe(true);
    expect(component.IsCellSelected('missing', ColumnKeys[0])).toBe(false);
    expect(component.IsCellSelected(Rows[0].Key, 'missing')).toBe(false);

    (cells()[7] as HTMLElement).click();
    const lookup = vi.spyOn(component, 'IsCellSelected');
    fixture.detectChanges();
    expect(selected()).toEqual([false, false, false, false, false, false, true, true]);
    expect(lookup).not.toHaveBeenCalled();
    component.ActiveDrilldownTabId = 'stale-id';
    expect(component.HydratedDrilldownTabs[0].Tab.id).toBe('quarter=q1&region=east');
    expect(component.IsCellSelected(Rows[0].Key, ColumnKeys[0])).toBe(true);
    // A direct assignment alone does not mark the OnPush view dirty.
    fixture.componentRef.setInput('selectedRecordId', 'o3');
    fixture.detectChanges();
    expect(selected()).toEqual([true, true, false, false, false, false, false, false]);
    lookup.mockRestore();
  });

  it('opens drilldown panel powered by mj-entity-data-grid when clicking a cross-tab cell', () => {
    const fixture = renderPivot();
    const selected = Capture(fixture.componentInstance.recordSelected);
    const openGrid = Capture(fixture.componentInstance.DrilldownToGridRequested);
    const cells = QueryAll(fixture, '.pivot-data-cell');
    expect(cells.length).toBeGreaterThan(0);
    (cells[0] as HTMLElement).click();
    fixture.detectChanges();

    expect(Query(fixture, '[data-testid="pivot-drilldown-panel"]')).not.toBeNull();
    expect(Query(fixture, '[data-testid="pivot-drilldown-panel"] mj-entity-data-grid')).not.toBeNull();
    // Clicking a Pivot cell opens the drill-down tab ONLY — never auto-opens the Record Inspector drawer
    expect(selected).toHaveLength(0);

    // Explicitly clicking a row in the drill-down grid DOES emit recordSelected
    fixture.componentInstance.OnDrilldownRowClick(
      new AfterRowClickEventArgs(null, ORDER_RECORDS[0], 0, ORDER_RECORDS[0].ID, new MouseEvent('click'))
    );
    expect(selected).toEqual([ORDER_RECORDS[0]]);

    (Query(fixture, '[data-testid="pivot-drilldown-open-grid-btn"]') as HTMLElement).click();
    expect(openGrid).toHaveLength(1);
    expect(openGrid[0].Filters.length).toBeGreaterThan(0);
  });

  it('updates config from prop sheet row/op controls', () => {
    const fixture = renderPivot();
    const changes = Capture(fixture.componentInstance.configChanged);
    fixture.componentInstance.ToggleSettings();
    fixture.detectChanges();

    const opDropdownDe = fixture.debugElement.query(By.css('[data-testid="pivot-op-select"]'));
    expect(opDropdownDe).not.toBeNull();
    const opDropdown = opDropdownDe.componentInstance as MJDropdownComponent;
    expect(opDropdown.Filterable).toBe(true);
    opDropdown.ValueChange.emit('avg');
    fixture.detectChanges();

    expect(changes).toHaveLength(1);
    expect((changes[0] as PivotViewConfig).values?.[0].op).toBe('avg');
  });

  it('surfaces omitted FLS notice when a configured metric field is read-denied', () => {
    const provider = {
      CurrentUser: { ID: 'u-restricted', Name: 'Restricted User' } as UserInfo,
    } as IMetadataProvider;
    const fixture = renderPivot(
      {
        rowFields: ['Region'],
        columnFields: ['Quarter'],
        values: [{ field: 'Revenue', op: 'sum', label: 'Sum(Revenue)' }],
      },
      buildSalesEntity(true),
      provider
    );
    expect(fixture.componentInstance.Projection.OmittedFlsFields).toContain('Revenue');
    expect(Query(fixture, '.pivot-fls-notice')?.textContent).toContain('Revenue');
  });

  it('opens multiple drilldown tabs across cells & headers, deduplicates clicks, persists vertical split size, and resets tabs on ResetDrilldownTabs', () => {
    const fixture = renderPivot();
    const comp = fixture.componentInstance;
    const changes = Capture(comp.configChanged);

    // 0 tabs -> no vertical split pane
    expect(Query(fixture, 'mj-split-pane')).toBeNull();

    // 1. Click first cross-tab cell (East × Q1)
    const cells = QueryAll(fixture, '.pivot-data-cell');
    (cells[0] as HTMLElement).click();
    fixture.detectChanges();

    const splitDe = fixture.debugElement.query(By.directive(MJSplitPaneComponent));
    expect(splitDe).not.toBeNull();
    expect((splitDe.componentInstance as MJSplitPaneComponent).Direction).toBe('vertical');
    expect(comp.DrilldownTabs).toHaveLength(1);
    expect(comp.DrilldownTabs[0].label).toBe('Region: East × Quarter: Q1');
    expect(comp.DrilldownRecords).toHaveLength(1);

    // 2. Click a row header (West) -> opens second tab
    const rowLabels = QueryAll(fixture, 'tbody .pivot-row-label');
    (rowLabels[1] as HTMLElement).click();
    fixture.detectChanges();

    expect(comp.DrilldownTabs).toHaveLength(2);
    expect(comp.DrilldownTabs[1].label).toBe('Region: West');
    expect(comp.ActiveDrilldownTabId).toBe(comp.DrilldownTabs[1].id);
    expect(comp.DrilldownRecords).toHaveLength(2);

    // 3. Re-click first live cell (East × Q1) inside the split pane -> focuses existing tab 0 without duplicating
    const liveCells = QueryAll(fixture, '.pivot-data-cell');
    (liveCells[0] as HTMLElement).click();
    fixture.detectChanges();

    expect(comp.DrilldownTabs).toHaveLength(2);
    expect(comp.ActiveDrilldownTabId).toBe(comp.DrilldownTabs[0].id);

    // 4. Resize vertical splitter -> persists drilldownSplitSize
    (splitDe.componentInstance as MJSplitPaneComponent).ResizeEnd.emit(60);
    fixture.detectChanges();
    expect(comp.DrilldownSplitSize).toBe(60);
    expect((changes[changes.length - 1] as PivotViewConfig).drilldownSplitSize).toBe(60);

    // 5. Close active tab 0 -> switches to tab 1 (Region: West)
    const closeBtns = QueryAll(fixture, '[data-testid="drilldown-tab-close"]');
    (closeBtns[0] as HTMLElement).click();
    fixture.detectChanges();
    expect(comp.DrilldownTabs).toHaveLength(1);
    expect(comp.DrilldownTabs[0].label).toBe('Region: West');

    // 6. ResetDrilldownTabs -> closes open tabs while keeping 60% split size
    comp.ResetDrilldownTabs();
    fixture.detectChanges();
    expect(comp.DrilldownTabs).toHaveLength(0);
    expect(comp.DrilldownSplitSize).toBe(60);
    expect(Query(fixture, 'mj-split-pane')).toBeNull();
  });

  it('re-hydrates persisted drilldownTabs, activeDrilldownTabId, and drilldownSplitSize from saved PivotViewConfig', () => {
    const fixture = renderPivot({
      rowFields: ['Region'],
      columnFields: ['Quarter'],
      values: [{ field: 'Revenue', op: 'sum', label: 'Sum(Revenue)' }],
      drilldownTabs: [
        {
          id: 'quarter=q1&region=east',
          label: 'Region: East × Quarter: Q1',
          filterPredicates: [
            { Field: 'Region', FieldLabel: 'Region', Value: 'East', IsBlank: false },
            { Field: 'Quarter', FieldLabel: 'Quarter', Value: 'Q1', IsBlank: false },
          ],
        },
        {
          id: 'region=west',
          label: 'Region: West',
          filterPredicates: [{ Field: 'Region', FieldLabel: 'Region', Value: 'West', IsBlank: false }],
        },
      ],
      activeDrilldownTabId: 'region=west',
      drilldownSplitSize: 50,
    });
    const comp = fixture.componentInstance;

    expect(comp.DrilldownTabs).toHaveLength(2);
    expect(comp.ActiveDrilldownTabId).toBe('region=west');
    expect(comp.DrilldownRecords).toHaveLength(2);
    expect(comp.DrilldownSplitSize).toBe(50);
    expect(QueryAll(fixture, '[data-testid="drilldown-tab"]')).toHaveLength(2);
  });

  it('flushes closed drilldown tabs immediately via UserInfoEngine.SetSetting on Default view', () => {
    const entity = buildSalesEntity();
    const settingKey = `mj.view.drilldown.pivot.${entity.ID}`;
    const setSettingSpy = vi.spyOn(UserInfoEngine.Instance, 'SetSetting').mockResolvedValue(true);
    const setDebouncedSpy = vi.spyOn(UserInfoEngine.Instance, 'SetSettingDebounced');
    vi.spyOn(UserInfoEngine.Instance, 'GetSetting').mockReturnValue(undefined);

    const fixture = renderPivot(
      {
        rowFields: ['Region'],
        columnFields: ['Quarter'],
        values: [{ field: 'Revenue', op: 'sum', label: 'Sum(Revenue)' }],
      },
      entity
    );
    const comp = fixture.componentInstance;

    // Open then close tab on Default view -> immediate SetSetting flush with empty drilldownTabs
    (QueryAll(fixture, '.pivot-data-cell')[0] as HTMLElement).click();
    fixture.detectChanges();
    expect(comp.DrilldownTabs).toHaveLength(1);

    setSettingSpy.mockClear();
    setDebouncedSpy.mockClear();
    (Query(fixture, '[data-testid="drilldown-tab-close"]') as HTMLElement).click();
    fixture.detectChanges();

    expect(comp.DrilldownTabs).toHaveLength(0);
    expect(setSettingSpy).toHaveBeenCalledTimes(1);
    expect(setSettingSpy.mock.calls[0][0]).toBe(settingKey);
    const persisted = JSON.parse(setSettingSpy.mock.calls[0][1]) as { drilldownTabs: unknown[]; activeDrilldownTabId: string | null };
    expect(persisted.drilldownTabs).toEqual([]);
    expect(persisted.activeDrilldownTabId).toBeNull();
    expect(setDebouncedSpy).not.toHaveBeenCalled();
  });

  it('never leaks default-view drilldown tabs from UserInfoEngine into a Saved View even when SavedViewID arrives after entity', () => {
    const entity = buildSalesEntity();
    vi.spyOn(UserInfoEngine.Instance, 'GetSetting').mockReturnValue(
      JSON.stringify({
        drilldownTabs: [
          {
            id: 'region=west',
            label: 'Region: West',
            filterPredicates: [{ Field: 'Region', FieldLabel: 'Region', Value: 'West', IsBlank: false }],
          },
        ],
        activeDrilldownTabId: 'region=west',
        drilldownSplitSize: 40,
      })
    );

    const savedFixture = RenderComponentFixture(PivotViewRendererComponent, {
      imports: [EntityViewerModule],
      setup: (_instance, ref) => {
        ref.setInput('entity', entity);
        ref.setInput('records', ORDER_RECORDS);
        ref.setInput('config', {
          rowFields: ['Region'],
          columnFields: ['Quarter'],
          values: [{ field: 'Revenue', op: 'sum', label: 'Sum(Revenue)' }],
        });
        ref.setInput('SavedViewID', '22222222-2222-4222-8222-222222222222');
      },
    });
    expect(savedFixture.componentInstance.DrilldownTabs).toHaveLength(0);
    expect(Query(savedFixture, 'mj-split-pane')).toBeNull();
  });

  it('supports multi-level collapsible row hierarchies with bold parent subtotals', () => {
    const entity = new EntityInfo({
      ID: 'E0000103-0000-0000-0000-000000000103',
      Name: 'Sales',
      Status: 'Active',
      BaseTable: 'Sale',
      BaseView: 'vwSales',
      Fields: [
        { ID: 'F1', Name: 'ID', Type: 'uniqueidentifier', AllowsNull: false, IsPrimaryKey: true },
        { ID: 'F2', Name: 'Region', Type: 'nvarchar', Length: 50, AllowsNull: false, Sequence: 1 },
        { ID: 'F3', Name: 'Tier', Type: 'nvarchar', Length: 50, AllowsNull: false, Sequence: 2 },
        { ID: 'F4', Name: 'Quarter', Type: 'nvarchar', Length: 20, AllowsNull: false, Sequence: 3 },
        { ID: 'F5', Name: 'Revenue', Type: 'decimal', AllowsNull: false, Sequence: 4 },
      ],
    });
    const records = [
      { ID: '1', Region: 'Midwest', Tier: 'Enterprise', Quarter: 'Q1', Revenue: 1400 },
      { ID: '2', Region: 'Midwest', Tier: 'Specialty', Quarter: 'Q1', Revenue: 600 },
      { ID: '3', Region: 'West', Tier: 'Enterprise', Quarter: 'Q1', Revenue: 900 },
    ];
    const fixture = RenderComponentFixture(PivotViewRendererComponent, {
      imports: [EntityViewerModule],
      setup: (_inst, ref) => {
        ref.setInput('entity', entity);
        ref.setInput('records', records);
        ref.setInput('config', {
          rowFields: ['Region', 'Tier'],
          columnFields: ['Quarter'],
          values: [{ field: 'Revenue', op: 'sum', label: 'Sum(Revenue)', format: 'currency' }],
          showSubtotals: true,
        });
      },
    });
    const comp = fixture.componentInstance;
    expect(comp.UseHierarchyColumn).toBe(true);
    // 2 subtotal rows (Midwest, West) + 3 leaf rows = 5 rows
    expect(comp.Projection.Rows).toHaveLength(5);
    expect(QueryAll(fixture, 'tr.pivot-subtotal-row')).toHaveLength(2);
    expect(Query(fixture, '.pivot-grand-total-cell')?.textContent?.trim()).toBe('$2,900');

    // Collapse Midwest subtotal row -> hides its 2 child rows leaving 3 rows total
    const collapseBtns = QueryAll(fixture, '[data-testid="pivot-collapse-toggle"]');
    expect(collapseBtns).toHaveLength(2);
    (collapseBtns[0] as HTMLElement).click();
    fixture.detectChanges();
    expect(comp.Projection.Rows).toHaveLength(3);
    expect(Query(fixture, '[data-testid="pivot-collapsed-badge"]')).not.toBeNull();
  });

  it('supports ShowAs percentages, Heatmap shading, Inline Data Bars, and Compact Card Mode', () => {
    const fixture = renderPivot({
      rowFields: ['Region'],
      columnFields: ['Quarter'],
      values: [{ field: 'Revenue', op: 'sum', label: '% Row', showAs: 'percent_of_row' }],
      cellVisualization: 'heatmap',
    });
    const comp = fixture.componentInstance;
    const firstCell = QueryAll(fixture, '.pivot-data-cell')[0] as HTMLElement;
    expect(firstCell.textContent?.trim()).toContain('%');
    expect(firstCell.style.background).toContain('color-mix');

    // Switch to Inline Data Bars via toolbar toggle
    (Query(fixture, '[data-testid="pivot-viz-databars"]') as HTMLElement).click();
    fixture.detectChanges();
    expect(comp.EffectiveCellVisualization).toBe('databars');
    expect(QueryAll(fixture, '[data-testid="pivot-data-bar"]').length).toBeGreaterThan(0);

    // Compact Card Mode hides toolbar and Field Wells drawer
    fixture.componentRef.setInput('config', { ...comp.config, compactCardMode: true });
    fixture.detectChanges();
    expect(Query(fixture, '[data-testid="pivot-toolbar"]')).toBeNull();
    expect(Query(fixture, '[data-testid="pivot-field-wells-drawer"]')).toBeNull();
  });

  it('P2 #17: normalizes legacy heatmapMode: "data_bars" to canonical cellVisualization: "databars" and emits canonical key on toggle', () => {
    const fixture = renderPivot({
      rowFields: ['Region'],
      columnFields: ['Quarter'],
      values: [{ field: 'Revenue', op: 'sum', label: 'Sum(Revenue)' }],
      heatmapMode: 'data_bars',
    });
    const comp = fixture.componentInstance;
    const changes = Capture(comp.configChanged);

    expect(comp.EffectiveCellVisualization).toBe('databars');
    expect(QueryAll(fixture, '[data-testid="pivot-data-bar"]').length).toBeGreaterThan(0);

    // Toggling to Heatmap emits canonical cellVisualization and removes stale heatmapMode
    (Query(fixture, '[data-testid="pivot-viz-heatmap"]') as HTMLElement).click();
    fixture.detectChanges();
    expect(changes).toHaveLength(1);
    expect(changes[0].cellVisualization).toBe('heatmap');
    expect(changes[0].heatmapMode).toBeUndefined();
  });

  it('P1 #9: formats invalid currencyCode safely without throwing RangeError', () => {
    const safeCurrencyFixture = renderPivot({
      rowFields: ['Region'],
      columnFields: ['Quarter'],
      values: [{ field: 'Revenue', op: 'sum', label: 'Sum(Revenue)', format: 'currency', currencyCode: '$' }],
    });
    expect(Query(safeCurrencyFixture, '.pivot-grand-total-cell')?.textContent?.trim()).toContain('$750');
  });

  it('P1 #9: handles malformed rowFields: null and non-array values without crashing', () => {
    expect(() =>
      renderPivot({
        rowFields: null as unknown as string[],
        values: 'Revenue' as unknown as PivotViewConfig['values'],
      })
    ).not.toThrow();
  });

  it('P1 #12: exports display-transformed % Grand Totals and disambiguates colliding "Total" data column headers', () => {
    const collisionRecords = [
      { ID: '1', Region: 'East', Quarter: 'Q1', Revenue: 20 },
      { ID: '2', Region: 'East', Quarter: 'Total', Revenue: 80 },
    ];
    const exportFixture = RenderComponentFixture(PivotViewRendererComponent, {
      imports: [EntityViewerModule],
      setup: (_inst, ref) => {
        ref.setInput('entity', buildSalesEntity());
        ref.setInput('records', collisionRecords);
        ref.setInput('config', {
          rowFields: ['Region'],
          columnFields: ['Quarter'],
          values: [{ field: 'Revenue', op: 'sum', label: '% Row', showAs: 'percent_of_row' }],
        });
      },
    });
    const matrix = exportFixture.componentInstance.BuildExportMatrix();
    const exportObjects = exportFixture.componentInstance.BuildExportRecords(matrix);

    // Headers are unique (data column "Total" vs summary column "Total (Summary)")
    expect(new Set(matrix.Headers).size).toBe(matrix.Headers.length);
    expect(matrix.Headers).toContain('Total');
    expect(matrix.Headers).toContain('Total (Summary)');

    // Body row preserves both the data column "Total" (0.8) and the summary column (1.0) without key collision!
    const eastObj = exportObjects.find((r) => r['Region'] === 'East')!;
    expect(eastObj['Q1']).toBeCloseTo(0.2);
    expect(eastObj['Total']).toBeCloseTo(0.8);
    expect(eastObj['Total (Summary)']).toBeCloseTo(1.0);

    // Grand Total row emits display-transformed % (1.0), NOT raw 100!
    const grandTotalObj = exportObjects.find((r) => r['Region'] === 'Grand Total')!;
    expect(grandTotalObj['Total (Summary)']).toBeCloseTo(1.0);
  });

  it('P1-I: renders duplicate metric labels distinctly using index-aligned arrays when present on Projection', () => {
    const fixture = renderPivot({
      rowFields: ['Region'],
      columnFields: ['Quarter'],
      values: [
        { field: 'Revenue', op: 'sum', label: 'Revenue' },
        { field: 'Revenue', op: 'avg', label: 'Revenue' },
      ],
      cellVisualization: 'heatmap',
    });
    const comp = fixture.componentInstance;

    // Populate index-aligned projection arrays (matching the viewing-core contract for duplicate metric labels)
    const indexedRow = {
      ...comp.Projection.Rows[0],
      CellValues: new Map([['Q1', [400, 200]]]),
      DisplayCellValues: new Map([['Q1', [400, 200]]]),
      RowTotalValues: [400, 200],
      DisplayRowTotalValues: [400, 200],
    };
    comp.Projection = {
      ...comp.Projection,
      MetricLabels: ['Revenue', 'Revenue'],
      ColumnKeys: ['Q1'],
      ColumnHeaders: [['Q1']],
      Rows: [indexedRow],
      ColumnTotalValues: new Map([['Q1', [400, 200]]]),
      DisplayColumnTotalValues: new Map([['Q1', [400, 200]]]),
      GrandTotalValues: [400, 200],
      DisplayGrandTotalValues: [400, 200],
      MetricBoundsByIndex: [
        { Min: 0, Max: 400 },
        { Min: 0, Max: 400 },
      ],
    } as typeof comp.Projection;
    (comp as unknown as { Cdr: { markForCheck(): void } }).Cdr.markForCheck();
    fixture.detectChanges();

    const dataCells = QueryAll(fixture, 'tbody .pivot-data-cell .pivot-cell-value').map((el) => el.textContent?.trim());
    expect(dataCells).toEqual(['400', '200']);

    const rowTotals = QueryAll(fixture, 'tbody .pivot-row-total-cell .pivot-cell-value').map((el) => el.textContent?.trim());
    expect(rowTotals).toEqual(['400', '200']);

    const grandTotals = QueryAll(fixture, 'tfoot .pivot-grand-total-cell').map((el) => el.textContent?.trim());
    expect(grandTotals).toEqual(['400', '200']);
  });

  it('matches date-bucketed Pivot cells (> 0 rows) and emits valid SQL range filter on Open as Grid Filter', () => {
    const ordersEntity = new EntityInfo({
      ID: 'E0000203-0000-0000-0000-000000000203',
      Name: 'Orders',
      Status: 'Active',
      BaseTable: 'Order',
      BaseView: 'vwOrders',
      Fields: [
        { ID: 'F1', Name: 'ID', Type: 'uniqueidentifier', AllowsNull: false, IsPrimaryKey: true },
        { ID: 'F2', Name: 'Region', Type: 'nvarchar', Length: 50, AllowsNull: false, Sequence: 1 },
        { ID: 'F3', Name: 'OrderDate', Type: 'date', AllowsNull: true, Sequence: 2 },
        { ID: 'F4', Name: 'Revenue', Type: 'decimal', AllowsNull: false, Sequence: 3 },
      ],
    });
    const orderRecords = [
      { ID: 'p1', Region: 'West', OrderDate: '2025-10-03T12:00:00Z', Revenue: 100 },
      { ID: 'p2', Region: 'West', OrderDate: '2025-10-28T00:00:00Z', Revenue: 250 },
      { ID: 'p3', Region: 'West', OrderDate: '2025-11-01T00:00:00Z', Revenue: 400 },
      { ID: 'p4', Region: 'East', OrderDate: '2025-10-15T00:00:00Z', Revenue: 300 },
    ];

    const fixture = RenderComponentFixture(PivotViewRendererComponent, {
      imports: [EntityViewerModule],
      setup: (_inst, ref) => {
        ref.setInput('entity', ordersEntity);
        ref.setInput('records', orderRecords);
        ref.setInput('config', {
          rowFields: ['Region'],
          columnFields: ['OrderDate'],
          dateBuckets: { OrderDate: 'month' },
          values: [{ field: 'Revenue', op: 'sum', label: 'Sum(Revenue)' }],
        });
      },
    });
    const comp = fixture.componentInstance;
    const openGrid = Capture(comp.DrilldownToGridRequested);

    expect(comp.Projection.ColumnHeaders).toEqual([['2025-10'], ['2025-11']]);

    // Click cell (Region = West, OrderDate = 2025-10) -> 2 matching rows (NOT 0!)
    comp.OnCellClicked(['West'], comp.Projection.ColumnKeys[0], 0);
    fixture.detectChanges();

    expect(comp.DrilldownTabs).toHaveLength(1);
    expect(comp.DrilldownRecords).toHaveLength(2);
    expect(comp.DrilldownRecords.map((r) => r['ID'])).toEqual(['p1', 'p2']);
    expect(comp.BuildGridFilterSqlForTab(comp.DrilldownTabs[0])).toBe(
      "[Region] = 'West' AND ([OrderDate] >= '2025-10-01' AND [OrderDate] < '2025-11-01')"
    );

    // Open as Grid Filter emits range SQL + DateRanges
    (Query(fixture, '[data-testid="pivot-drilldown-open-grid-btn"]') as HTMLElement).click();
    expect(openGrid).toHaveLength(1);
    const req = openGrid[0] as PivotDrilldownFilterRequest;
    expect(req.SqlFilter).toBe(
      "[Region] = 'West' AND ([OrderDate] >= '2025-10-01' AND [OrderDate] < '2025-11-01')"
    );
    expect(req.DateRanges).toEqual([
      { Field: 'OrderDate', Bucket: 'month', StartDate: '2025-10-01', EndExclusiveDate: '2025-11-01' },
    ]);

    // Column header click (OrderDate = 2025-10) -> all 3 October records across East & West
    comp.OnColumnHeaderClicked(comp.Projection.ColumnKeys[0], 0);
    fixture.detectChanges();
    expect(comp.DrilldownRecords.map((r) => r['ID'])).toEqual(['p1', 'p2', 'p4']);
    expect(comp.BuildGridFilterSqlForTab(comp.DrilldownTabs[1])).toBe(
      "([OrderDate] >= '2025-10-01' AND [OrderDate] < '2025-11-01')"
    );

    // Keep the same saved filters and row objects. Each new pass must
    // consult the current date bucket even if the column was already used.
    comp.config = { ...comp.config, dateBuckets: { OrderDate: 'year' } };
    expect(comp.DrilldownRecords).toEqual([]);
    comp.config = { ...comp.config, dateBuckets: { OrderDate: 'month' } };
    expect(comp.DrilldownRecords.map(r => r['ID'])).toEqual(['p1', 'p2', 'p4']);
    comp.records = orderRecords.slice(1);
    expect(comp.DrilldownRecords.map(r => r['ID'])).toEqual(['p2', 'p4']);
  });

  it('P1-11: emits timezone-aligned ISO-8601 instant bounds for datetimeoffset date-bucketed Pivot drill-downs', () => {
    const dtEntity = new EntityInfo({
      ID: 'E0000203-0000-0000-0000-000000000209',
      Name: 'Telemetry',
      Status: 'Active',
      BaseTable: 'Telemetry',
      BaseView: 'vwTelemetry',
      Fields: [
        { ID: 'F1', Name: 'ID', Type: 'uniqueidentifier', AllowsNull: false, IsPrimaryKey: true },
        { ID: 'F2', Name: 'Region', Type: 'nvarchar', Length: 50, AllowsNull: false, Sequence: 1 },
        { ID: 'F3', Name: 'OccurredAt', Type: 'datetimeoffset', AllowsNull: true, Sequence: 2 },
        { ID: 'F4', Name: 'Revenue', Type: 'decimal', AllowsNull: false, Sequence: 3 },
      ],
    });
    const expectedStart = new Date(2026, 2, 8, 0, 0, 0, 0).toISOString();
    const expectedEnd = new Date(2026, 2, 9, 0, 0, 0, 0).toISOString();

    const fixture = RenderComponentFixture(PivotViewRendererComponent, {
      imports: [EntityViewerModule],
      setup: (_inst, ref) => {
        ref.setInput('entity', dtEntity);
        ref.setInput('records', [
          { ID: 't1', Region: 'West', OccurredAt: new Date(2026, 2, 8, 12, 0, 0, 0).toISOString(), Revenue: 250 },
        ]);
        ref.setInput('config', {
          rowFields: ['Region'],
          columnFields: ['OccurredAt'],
          dateBuckets: { OccurredAt: 'day' },
          values: [{ field: 'Revenue', op: 'sum', label: 'Sum(Revenue)' }],
        });
      },
    });
    const comp = fixture.componentInstance;
    const openGrid = Capture(comp.DrilldownToGridRequested);

    comp.OnCellClicked(['West'], comp.Projection.ColumnKeys[0], 0);
    fixture.detectChanges();

    (Query(fixture, '[data-testid="pivot-drilldown-open-grid-btn"]') as HTMLElement).click();
    expect(openGrid).toHaveLength(1);
    const req = openGrid[0] as PivotDrilldownFilterRequest;
    expect(req.DateRanges).toEqual([
      {
        Field: 'OccurredAt',
        Bucket: 'day',
        StartDate: expectedStart,
        EndExclusiveDate: expectedEnd,
      },
    ]);
    expect(req.SqlFilter).toBe(
      `[Region] = 'West' AND ([OccurredAt] >= '${expectedStart}' AND [OccurredAt] < '${expectedEnd}')`
    );
  });
});
