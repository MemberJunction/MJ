import { beforeEach, describe, expect, it, vi } from 'vitest';
import { By } from '@angular/platform-browser';
import { ComponentFixture } from '@angular/core/testing';
import { EntityInfo, IMetadataProvider, UserInfo } from '@memberjunction/core';
import { UserInfoEngine } from '@memberjunction/core-entities';
import { MJDropdownComponent, MJSplitPaneComponent } from '@memberjunction/ng-ui-components';
import { Capture, Query, QueryAll, RenderComponentFixture } from '@memberjunction/ng-test-utils';
import { EntityViewerModule } from '../../../module';
import { AfterRowClickEventArgs } from '../../entity-data-grid/events/grid-events';
import { ChartDateBucket, ChartSeriesEngine } from '@memberjunction/viewing-core';
import { ChartViewConfig } from './chart-view-prop-sheet.component';
import { ChartDrilldownFilterRequest, ChartViewRendererComponent } from './chart-view-renderer.component';

function buildDealsEntity(categoryReadable = true): EntityInfo {
  const entity = new EntityInfo({
    ID: 'E0000101-0000-0000-0000-000000000101',
    Name: 'Deals',
    Status: 'Active',
    BaseTable: 'Deal',
    BaseView: 'vwDeals',
    Fields: [
      { ID: 'F1', Name: 'ID', Type: 'uniqueidentifier', AllowsNull: false, IsPrimaryKey: true },
      { ID: 'F2', Name: 'DealName', Type: 'nvarchar', Length: 200, AllowsNull: false, IsNameField: true, Sequence: 1 },
      { ID: 'F3', Name: 'Stage', Type: 'nvarchar', Length: 50, AllowsNull: false, DefaultInView: true, Sequence: 2 },
      { ID: 'F4', Name: 'Amount', Type: 'decimal', AllowsNull: false, DefaultInView: true, Sequence: 3 },
    ],
  });

  if (!categoryReadable) {
    entity.EnableFieldLevelSecurity = true;
    vi.spyOn(entity, 'GetDeniedReadFields').mockReturnValue(new Set(['stage']));
  }
  return entity;
}

const DEAL_RECORDS = [
  { ID: 'd1', DealName: 'Acme Cloud', Stage: 'Qualified', Amount: 1200 },
  { ID: 'd2', DealName: 'Beta Enterprise', Stage: 'Qualified', Amount: 800 },
  { ID: 'd3', DealName: 'Gamma Renewal', Stage: 'Closed Won', Amount: 5000 },
];

function renderChart(
  config: ChartViewConfig = { chartType: 'bar', categoryField: 'Stage', valueField: 'Amount', op: 'sum' },
  entity = buildDealsEntity(),
  provider?: IMetadataProvider
): ComponentFixture<ChartViewRendererComponent> {
  return RenderComponentFixture(ChartViewRendererComponent, {
    imports: [EntityViewerModule],
    setup: (instance, ref) => {
      if (provider) {
        ref.setInput('Provider', provider);
      }
      ref.setInput('entity', entity);
      ref.setInput('records', DEAL_RECORDS);
      ref.setInput('config', config);
    },
  });
}

describe('ChartViewRendererComponent (DOM)', () => {
  beforeEach(() => {
    const store = new Map<string, string>();
    const mockEngine = Object.create(UserInfoEngine.prototype) as UserInfoEngine;
    mockEngine.GetSetting = (k: string) => store.get(k);
    mockEngine.SetSettingDebounced = (k: string, v: string) => {
      store.set(k, v);
    };
    vi.spyOn(UserInfoEngine, 'Instance', 'get').mockReturnValue(mockEngine);
  });

  it('renders <mj-bar-chart> with aggregated series and semantic --mj-viz-* palette tokens', () => {
    const fixture = renderChart();
    const comp = fixture.componentInstance;

    expect(Query(fixture, 'mj-bar-chart')).not.toBeNull();
    expect(comp.Projection.Categories).toEqual(['Closed Won', 'Qualified']);
    expect(comp.ThemedChartSeries).toEqual([
      {
        Name: 'Amount',
        Values: [5000, 2000],
        Color: 'var(--mj-viz-1)',
      },
    ]);
  });

  it('switches to donut slices when chartType changes in property sheet', () => {
    const fixture = renderChart();
    const changes = Capture(fixture.componentInstance.configChanged);
    fixture.componentInstance.ToggleSettings();
    fixture.detectChanges();

    const typeDropdownDe = fixture.debugElement.query(By.css('[data-testid="chart-type-select"]'));
    expect(typeDropdownDe).not.toBeNull();
    const typeDropdown = typeDropdownDe.componentInstance as MJDropdownComponent;
    expect(typeDropdown.Filterable).toBe(true);
    typeDropdown.ValueChange.emit('donut');
    fixture.detectChanges();

    expect(changes).toHaveLength(1);
    expect((changes[0] as ChartViewConfig).chartType).toBe('donut');
    expect(Query(fixture, 'mj-donut-chart')).not.toBeNull();
    expect(fixture.componentInstance.ThemedDonutSlices[0].Color).toBe('var(--mj-viz-1)');
  });

  it('opens drilldown panel powered by mj-entity-data-grid and emits DrilldownToGridRequested', () => {
    const fixture = renderChart();
    const selected = Capture(fixture.componentInstance.recordSelected);
    const openGrid = Capture(fixture.componentInstance.DrilldownToGridRequested);

    fixture.componentInstance.OnCategoryPointClick({
      CategoryIndex: 1,
      SeriesIndex: 0,
      Category: 'Qualified',
      SeriesName: 'Series',
      Value: 2000,
      Percent: null,
    });
    fixture.detectChanges();

    expect(Query(fixture, '[data-testid="chart-drilldown-panel"]')).not.toBeNull();
    expect(Query(fixture, '[data-testid="chart-drilldown-panel"] mj-entity-data-grid')).not.toBeNull();
    expect(fixture.componentInstance.DrilldownRecords).toHaveLength(2);
    // Drilling down MUST NOT auto-open the Record Inspector drawer (0 recordSelected emissions)
    expect(selected).toHaveLength(0);

    // Explicitly clicking a row in the drill-down grid DOES emit recordSelected
    fixture.componentInstance.OnDrilldownRowClick(
      new AfterRowClickEventArgs(null, DEAL_RECORDS[0], 0, DEAL_RECORDS[0].ID, new MouseEvent('click'))
    );
    expect(selected).toEqual([DEAL_RECORDS[0]]);

    (Query(fixture, '[data-testid="chart-drilldown-open-grid-btn"]') as HTMLElement).click();
    expect(openGrid).toHaveLength(1);
    expect(openGrid[0].Filters).toEqual([{ Field: 'Stage', Value: 'Qualified', IsBlank: false }]);
  });

  it('displays FLS shield empty state when category field is read-denied', () => {
    const provider = {
      CurrentUser: { ID: 'u-restricted', Name: 'Restricted User' } as UserInfo,
    } as IMetadataProvider;
    const fixture = renderChart(
      { chartType: 'bar', categoryField: 'Stage', op: 'count' },
      buildDealsEntity(false),
      provider
    );
    expect(fixture.componentInstance.Projection.RestrictedByFls).toBe(true);
    expect(Query(fixture, 'mj-bar-chart')).toBeNull();
  });

  it('opens multiple drilldown tabs, deduplicates clicks, switches & closes tabs, and hides vertical split-pane when empty', () => {
    const fixture = renderChart();
    const comp = fixture.componentInstance;
    const changes = Capture(comp.configChanged);

    // Initially 0 tabs -> no vertical split pane rendered (chart takes 100% height)
    expect(Query(fixture, 'mj-split-pane')).toBeNull();
    expect(Query(fixture, '[data-testid="chart-drilldown-panel"]')).toBeNull();

    // 1. Click 'Qualified' bar -> opens tab 1 inside vertical <mj-split-pane>
    comp.OnCategoryPointClick({
      CategoryIndex: 1,
      SeriesIndex: 0,
      Category: 'Qualified',
      SeriesName: 'Amount',
      Value: 2000,
      Percent: null,
    });
    fixture.detectChanges();

    const splitDe = fixture.debugElement.query(By.directive(MJSplitPaneComponent));
    expect(splitDe).not.toBeNull();
    expect((splitDe.componentInstance as MJSplitPaneComponent).Direction).toBe('vertical');
    expect(QueryAll(fixture, '[data-testid="drilldown-tab"]')).toHaveLength(1);
    expect(comp.DrilldownTabs[0].label).toBe('Stage: Qualified');
    expect(comp.DrilldownRecords).toHaveLength(2);

    // 2. Click 'Closed Won' bar -> opens tab 2 and focuses it
    comp.OnCategoryPointClick({
      CategoryIndex: 0,
      SeriesIndex: 0,
      Category: 'Closed Won',
      SeriesName: 'Amount',
      Value: 5000,
      Percent: null,
    });
    fixture.detectChanges();

    const tabsAfterTwo = QueryAll(fixture, '[data-testid="drilldown-tab"]');
    expect(tabsAfterTwo).toHaveLength(2);
    expect(tabsAfterTwo[0].textContent).toContain('Stage: Qualified');
    expect(tabsAfterTwo[0].textContent).toContain('(2)');
    expect(tabsAfterTwo[1].textContent).toContain('Stage: Closed Won');
    expect(tabsAfterTwo[1].textContent).toContain('(1)');
    expect(comp.ActiveDrilldownTabId).toBe(comp.DrilldownTabs[1].id);
    expect(comp.DrilldownRecords).toHaveLength(1);

    // 3. Re-click 'Qualified' -> focuses existing tab 1 instead of creating a duplicate
    comp.OnCategoryPointClick({
      CategoryIndex: 1,
      SeriesIndex: 0,
      Category: 'Qualified',
      SeriesName: 'Amount',
      Value: 2000,
      Percent: null,
    });
    fixture.detectChanges();

    expect(QueryAll(fixture, '[data-testid="drilldown-tab"]')).toHaveLength(2);
    expect(comp.ActiveDrilldownTabId).toBe(comp.DrilldownTabs[0].id);
    expect(comp.DrilldownRecords).toHaveLength(2);

    // 4. Resize vertical splitter -> persists drilldownSplitSize via configChanged
    (splitDe.componentInstance as MJSplitPaneComponent).ResizeEnd.emit(58);
    fixture.detectChanges();
    expect(comp.DrilldownSplitSize).toBe(58);
    const lastConfig = changes[changes.length - 1] as ChartViewConfig;
    expect(lastConfig.drilldownSplitSize).toBe(58);
    expect(lastConfig.drilldownTabs).toHaveLength(2);

    // 5. Close active tab 1 via its × button -> activates adjacent tab 2
    const closeBtns = QueryAll(fixture, '[data-testid="drilldown-tab-close"]');
    (closeBtns[0] as HTMLElement).click();
    fixture.detectChanges();

    expect(QueryAll(fixture, '[data-testid="drilldown-tab"]')).toHaveLength(1);
    expect(comp.ActiveDrilldownTabId).toBe(comp.DrilldownTabs[0].id);
    expect(comp.DrilldownTabs[0].label).toBe('Stage: Closed Won');

    // 6. Close remaining tab -> hides drilldown pane & vertical split pane cleanly
    (Query(fixture, '[data-testid="drilldown-tab-close"]') as HTMLElement).click();
    fixture.detectChanges();

    expect(Query(fixture, '[data-testid="chart-drilldown-panel"]')).toBeNull();
    expect(Query(fixture, 'mj-split-pane')).toBeNull();
    expect(comp.DrilldownSplitSize).toBe(58);
  });

  it('re-hydrates persisted drilldownTabs, activeDrilldownTabId, and drilldownSplitSize from config and resets tabs on ResetDrilldownTabs while keeping split size', () => {
    const fixture = renderChart({
      chartType: 'bar',
      categoryField: 'Stage',
      valueField: 'Amount',
      op: 'sum',
      drilldownTabs: [
        {
          id: 'stage=qualified',
          label: 'Stage: Qualified',
          filterPredicates: [{ Field: 'Stage', FieldLabel: 'Stage', Value: 'Qualified', IsBlank: false }],
        },
        {
          id: 'stage=closed won',
          label: 'Stage: Closed Won',
          filterPredicates: [{ Field: 'Stage', FieldLabel: 'Stage', Value: 'Closed Won', IsBlank: false }],
        },
      ],
      activeDrilldownTabId: 'stage=closed won',
      drilldownSplitSize: 55,
    });
    const comp = fixture.componentInstance;

    expect(comp.DrilldownTabs).toHaveLength(2);
    expect(comp.ActiveDrilldownTabId).toBe('stage=closed won');
    expect(comp.DrilldownRecords).toHaveLength(1);
    expect(comp.DrilldownSplitSize).toBe(55);
    expect(Query(fixture, 'mj-split-pane')).not.toBeNull();

    // Filter change triggers ResetDrilldownTabs -> closes open tabs, keeps 55% split size
    comp.ResetDrilldownTabs();
    fixture.detectChanges();

    expect(comp.DrilldownTabs).toHaveLength(0);
    expect(comp.ActiveDrilldownTabId).toBeNull();
    expect(comp.DrilldownSplitSize).toBe(55);
    expect(Query(fixture, 'mj-split-pane')).toBeNull();
  });

  it('renders pie chart (<mj-donut-chart> with InnerRadiusRatio=0) when restored with config.chartType = pie', () => {
    const fixture = renderChart({
      chartType: 'pie',
      categoryField: 'Stage',
      valueField: 'Amount',
      op: 'sum',
    });
    expect(fixture.componentInstance.EffectiveChartType).toBe('pie');
    expect(fixture.componentInstance.EffectiveLegendPosition).toBe('right');
    expect(Query(fixture, 'mj-donut-chart')).not.toBeNull();
    expect(Query(fixture, 'mj-bar-chart')).toBeNull();
    expect(Query(fixture, '[data-testid="chart-legend"]')?.getAttribute('data-legend-position')).toBe('right');
  });

  it('applies default Top 8 + Other rollup for pie charts, matches drill-down tab swatch colors, supports Other drill-down + Open as Grid Filter, and persists topN/legendPosition', () => {
    const manyVendorRecords = Array.from({ length: 12 }, (_, idx) => ({
      ID: `d-${idx + 1}`,
      DealName: `Deal ${idx + 1}`,
      Stage: `Vendor ${String(idx + 1).padStart(2, '0')}`,
      Amount: (12 - idx) * 100, // Vendor 01 = 1200 ... Vendor 12 = 100
    }));

    const fixture = RenderComponentFixture(ChartViewRendererComponent, {
      imports: [EntityViewerModule],
      setup: (_instance, ref) => {
        ref.setInput('entity', buildDealsEntity());
        ref.setInput('records', manyVendorRecords);
        ref.setInput('config', { chartType: 'pie', categoryField: 'Stage', valueField: 'Amount', op: 'sum' });
      },
    });
    const comp = fixture.componentInstance;
    const changes = Capture(comp.configChanged);
    const openGrid = Capture(comp.DrilldownToGridRequested);

    // 1. Default Top 8 + Other rollup = 9 slices (4 tail categories folded into Other)
    expect(comp.EffectiveTopN).toBe(8);
    expect(comp.Projection.TruncatedCategoryCount).toBe(4);
    expect(comp.ThemedDonutSlices).toHaveLength(9);
    expect(comp.ThemedDonutSlices[0].Label).toBe('Vendor 01');
    expect(comp.ThemedDonutSlices[0].Color).toBe('var(--mj-viz-1)');
    expect(comp.ThemedDonutSlices[8].Label).toBe('Other');
    expect(comp.ThemedDonutSlices[8].Color).toBe('var(--mj-text-muted)');
    expect(comp.ThemedDonutSlices[8].Value).toBe(400 + 300 + 200 + 100);

    // 2. Right legend renders 9 clickable items with value + percent; clicking item 0 drills down with matching color
    const legendItems = QueryAll(fixture, '[data-testid="chart-legend-item"]');
    expect(legendItems).toHaveLength(9);
    expect(legendItems[0].textContent).toContain('Vendor 01');
    expect(legendItems[0].textContent).toContain('%');

    (legendItems[0] as HTMLElement).click();
    fixture.detectChanges();

    expect(comp.DrilldownTabs).toHaveLength(1);
    expect(comp.DrilldownTabs[0].accentColor).toBe('var(--mj-viz-1)');
    const firstSwatch = Query(fixture, '[data-testid="drilldown-tab-swatch"]') as HTMLElement;
    expect(firstSwatch).not.toBeNull();
    expect(firstSwatch.style.background).toBe('var(--mj-viz-1)');

    // 3. Clicking the "Other" slice drills down to ALL 4 tail records (Vendor 09..12) with neutral accent color
    comp.OnDonutSliceClick({ SliceIndex: 8, Label: 'Other', Value: 1000, Percent: 13 });
    fixture.detectChanges();

    expect(comp.DrilldownTabs).toHaveLength(2);
    expect(comp.DrilldownTabs[1].label).toBe('Stage: Other');
    expect(comp.DrilldownTabs[1].accentColor).toBe('var(--mj-text-muted)');
    expect(comp.DrilldownRecords.map((r) => r['Stage'])).toEqual([
      'Vendor 09',
      'Vendor 10',
      'Vendor 11',
      'Vendor 12',
    ]);

    // 4. "Open as Grid Filter" on the "Other" tab emits ExcludeValues for the top 8 categories
    (Query(fixture, '[data-testid="chart-drilldown-open-grid-btn"]') as HTMLElement).click();
    expect(openGrid).toHaveLength(1);
    expect(openGrid[0].Filters[0].ExcludeValues).toHaveLength(8);
    expect(openGrid[0].Filters[0].ExcludeValues).toContain('Vendor 01');

    // 5. Changing Top N and Legend position via property sheet updates chart & persists in configChanged
    comp.ToggleSettings();
    fixture.detectChanges();

    const topNDropdown = fixture.debugElement.query(By.css('[data-testid="chart-top-n-select"]'))
      .componentInstance as MJDropdownComponent;
    topNDropdown.ValueChange.emit('5');
    fixture.detectChanges();
    expect(comp.EffectiveTopN).toBe(5);
    expect(comp.ThemedDonutSlices).toHaveLength(6); // Top 5 + Other

    const legendDropdown = fixture.debugElement.query(By.css('[data-testid="chart-legend-position-select"]'))
      .componentInstance as MJDropdownComponent;
    legendDropdown.ValueChange.emit('bottom');
    fixture.detectChanges();
    expect(Query(fixture, '[data-testid="chart-legend"]')?.getAttribute('data-legend-position')).toBe('bottom');

    legendDropdown.ValueChange.emit('hidden');
    fixture.detectChanges();
    expect(Query(fixture, '[data-testid="chart-legend"]')).toBeNull();

    const finalConfig = changes[changes.length - 1] as ChartViewConfig;
    expect(finalConfig.topN).toBe(5);
    expect(finalConfig.legendPosition).toBe('hidden');
  });

  it('flushes closed drilldown tabs immediately via UserInfoEngine.SetSetting on Default view', () => {
    const entity = buildDealsEntity();
    const settingKey = `mj.view.drilldown.chart.${entity.ID}`;
    const setSettingSpy = vi.spyOn(UserInfoEngine.Instance, 'SetSetting').mockResolvedValue(true);
    const setDebouncedSpy = vi.spyOn(UserInfoEngine.Instance, 'SetSettingDebounced');
    vi.spyOn(UserInfoEngine.Instance, 'GetSetting').mockReturnValue(undefined);

    const fixture = renderChart(
      { chartType: 'bar', categoryField: 'Stage', valueField: 'Amount', op: 'sum' },
      entity
    );
    const comp = fixture.componentInstance;

    // Open then close tab on Default view -> must flush immediately via SetSetting (not only debounced)
    comp.OnCategoryPointClick({
      SeriesIndex: 0,
      SeriesName: 'Sum(Amount)',
      CategoryIndex: 0,
      Category: 'Qualified',
      Value: 2000,
      Percent: null,
    });
    fixture.detectChanges();
    expect(comp.DrilldownTabs).toHaveLength(1);

    setSettingSpy.mockClear();
    setDebouncedSpy.mockClear();
    const closeBtn = Query(fixture, '[data-testid="drilldown-tab-close"]') as HTMLElement;
    closeBtn.click();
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
    const entity = buildDealsEntity();
    vi.spyOn(UserInfoEngine.Instance, 'GetSetting').mockReturnValue(
      JSON.stringify({
        drilldownTabs: [
          {
            id: 'stage=qualified',
            label: 'Stage: Qualified',
            filterPredicates: [{ Field: 'Stage', FieldLabel: 'Stage', Value: 'Qualified', IsBlank: false }],
          },
        ],
        activeDrilldownTabId: 'stage=qualified',
        drilldownSplitSize: 40,
      })
    );

    const savedFixture = RenderComponentFixture(ChartViewRendererComponent, {
      imports: [EntityViewerModule],
      setup: (_instance, ref) => {
        ref.setInput('entity', entity);
        ref.setInput('records', DEAL_RECORDS);
        ref.setInput('config', { chartType: 'pie', categoryField: 'Stage', valueField: 'Amount', op: 'sum' });
        ref.setInput('SavedViewID', '11111111-1111-4111-8111-111111111111');
      },
    });
    expect(savedFixture.componentInstance.DrilldownTabs).toHaveLength(0);
    expect(Query(savedFixture, 'mj-split-pane')).toBeNull();
  });

  it('closes a legacy string drilldown setting ("x.ai") on Default view and immediately overwrites it with empty drilldownTabs so reload stays at 0 tabs', () => {
    const entity = buildDealsEntity();
    const settingKey = `mj.view.drilldown.chart.${entity.ID}`;
    let storedValue: string | undefined = 'Qualified'; // legacy raw string format (like "x.ai")
    vi.spyOn(UserInfoEngine.Instance, 'GetSetting').mockImplementation((key: string) =>
      key === settingKey ? storedValue : undefined
    );
    const setSettingSpy = vi.spyOn(UserInfoEngine.Instance, 'SetSetting').mockImplementation(
      async (key: string, value: string) => {
        if (key === settingKey) {
          storedValue = value;
        }
        return true;
      }
    );

    const fixture = renderChart(
      { chartType: 'pie', categoryField: 'Stage', valueField: 'Amount', op: 'sum' },
      entity
    );
    const comp = fixture.componentInstance;
    const changes = Capture(comp.configChanged);

    // Migrated legacy string "Qualified" opened 1 tab
    expect(comp.DrilldownTabs).toHaveLength(1);
    expect(comp.DrilldownTabs[0].label).toBe('Stage: Qualified');

    // Close the final tab -> immediately persists empty JSON payload & emits drilldownCategory: null + drilldownTabs: []
    (Query(fixture, '[data-testid="drilldown-tab-close"]') as HTMLElement).click();
    fixture.detectChanges();

    expect(comp.DrilldownTabs).toHaveLength(0);
    expect(setSettingSpy).toHaveBeenCalledWith(settingKey, expect.stringContaining('"drilldownTabs":[]'));
    const parsedStored = JSON.parse(storedValue!) as { drilldownTabs: unknown[]; activeDrilldownTabId: string | null };
    expect(parsedStored.drilldownTabs).toEqual([]);
    expect(parsedStored.activeDrilldownTabId).toBeNull();

    const emitted = changes[changes.length - 1] as ChartViewConfig;
    expect(emitted.drilldownCategory).toBeNull();
    expect(emitted.drilldownTabs).toEqual([]);
    expect(emitted.activeDrilldownTabId).toBeNull();
  });

  it('renders dual-axis <mj-combo-chart> with bar + secondary line series and supports series pill visibility toggle', () => {
    const fixture = renderChart({
      chartType: 'combo',
      categoryField: 'Stage',
      valueField: 'Amount',
      op: 'sum',
      secondaryValueField: 'Amount',
      secondaryOp: 'avg',
      secondarySeriesLabel: 'Avg Deal',
      stacked: true,
    });
    const comp = fixture.componentInstance;
    const changes = Capture(comp.configChanged);

    expect(Query(fixture, 'mj-combo-chart')).not.toBeNull();
    expect(comp.ThemedChartSeries).toHaveLength(1);
    expect(comp.ThemedComboLineSeries).toHaveLength(1);
    expect(comp.ThemedComboLineSeries[0].Name).toBe('Avg Deal');

    // Interactive series toggle pills hide/show series and persist in config.hiddenSeries
    const pills = QueryAll(fixture, '[data-testid="chart-series-pill"]');
    expect(pills).toHaveLength(2);
    (pills[1] as HTMLElement).click();
    fixture.detectChanges();

    expect((changes[changes.length - 1] as ChartViewConfig).hiddenSeries).toEqual(['Avg Deal']);
    expect(comp.ThemedComboLineSeries).toHaveLength(0);
    expect(QueryAll(fixture, '[data-testid="chart-series-pill"]')[1].classList.contains('chart-series-pill--hidden')).toBe(true);
  });

  it('renders cartesian <mj-scatter-chart> with OLS regression trendline, floating studio popover, and compact card mode', () => {
    const scatterEntity = new EntityInfo({
      ID: 'E0000199-0000-0000-0000-000000000199',
      Name: 'Deals',
      Status: 'Active',
      BaseTable: 'Deal',
      BaseView: 'vwDeals',
      Fields: [
        { ID: 'F1', Name: 'ID', Type: 'uniqueidentifier', AllowsNull: false, IsPrimaryKey: true },
        { ID: 'F2', Name: 'DealName', Type: 'nvarchar', Length: 200, AllowsNull: false, IsNameField: true, Sequence: 1 },
        { ID: 'F3', Name: 'Score', Type: 'decimal', AllowsNull: false, Sequence: 2 },
        { ID: 'F4', Name: 'Amount', Type: 'decimal', AllowsNull: false, Sequence: 3 },
        { ID: 'F5', Name: 'Stage', Type: 'nvarchar', Length: 50, AllowsNull: false, Sequence: 4 },
      ],
    });
    const fixture = RenderComponentFixture(ChartViewRendererComponent, {
      imports: [EntityViewerModule],
      setup: (_inst, ref) => {
        ref.setInput('entity', scatterEntity);
        ref.setInput('records', [
          { ID: 'd1', DealName: 'A', Score: 10, Amount: 1000, Stage: 'Won' },
          { ID: 'd2', DealName: 'B', Score: 20, Amount: 2100, Stage: 'Won' },
          { ID: 'd3', DealName: 'C', Score: 30, Amount: 2900, Stage: 'Open' },
        ]);
        ref.setInput('config', {
          chartType: 'scatter',
          categoryField: 'Score',
          valueField: 'Amount',
          seriesField: 'Stage',
          showTrendline: true,
        });
      },
    });
    const comp = fixture.componentInstance;

    expect(Query(fixture, 'mj-scatter-chart')).not.toBeNull();
    expect(comp.Projection.Trendline).not.toBeNull();
    expect(comp.Projection.Trendline!.R2).toBeGreaterThan(0.95);

    // Floating Chart Studio popover opens cleanly without removing chart canvas
    comp.ToggleSettings();
    fixture.detectChanges();
    expect(Query(fixture, '[data-testid="chart-studio-popover"]')).not.toBeNull();

    // Compact Dashboard Card Mode hides toolbar and studio popover
    fixture.componentRef.setInput('config', { ...comp.config, compactCardMode: true });
    fixture.detectChanges();
    expect(Query(fixture, '[data-testid="chart-toolbar"]')).toBeNull();
    expect(Query(fixture, '[data-testid="chart-studio-popover"]')).toBeNull();
  });

  it('P1-G: handles malformed non-array hiddenSeries and non-string secondarySeriesLabel/groupOverflowLabel without throwing', () => {
    const malformedConfig = {
      chartType: 'combo',
      categoryField: 'Stage',
      valueField: 'Amount',
      op: 'sum',
      hiddenSeries: 'Amount',
      secondarySeriesLabel: 42,
      groupOverflowLabel: 99,
    } as unknown as ChartViewConfig;

    const fixture = renderChart(malformedConfig);
    expect(fixture.componentInstance.OverflowLabel).toBe('Other');
    expect(() => fixture.componentInstance.ToggleSeriesVisibility('Amount')).not.toThrow();

    // Array with mixed non-string elements also stays safe
    const mixedHiddenConfig = {
      chartType: 'bar',
      categoryField: 'Stage',
      valueField: 'Amount',
      op: 'sum',
      hiddenSeries: [123, null, 'Amount'],
    } as unknown as ChartViewConfig;
    expect(() => {
      fixture.componentRef.setInput('config', mixedHiddenConfig);
      fixture.detectChanges();
    }).not.toThrow();
  });

  it.each([true, false])('builds the projection once per Top-N refresh with groupOther=%s', groupOther => {
    const fixture = RenderComponentFixture(ChartViewRendererComponent, {
      imports: [EntityViewerModule],
      setup: (_inst, ref) => {
        ref.setInput('entity', buildDealsEntity());
        ref.setInput('config', {
          chartType: 'pie', categoryField: 'Stage', valueField: 'Amount',
          op: 'sum', sortBy: 'value_desc', topN: 1, groupOther,
        });
      },
    });
    const build = vi.spyOn(ChartSeriesEngine, 'Build');
    try {
      fixture.componentRef.setInput('records', [
        { ID: 'a', Stage: 'Other', Amount: 100 },
        { ID: 'b', Stage: 'B', Amount: 30 },
        { ID: 'c', Stage: 'C', Amount: 20 },
      ]);
      fixture.detectChanges();
      const projection = fixture.componentInstance.Projection;
      expect(build).toHaveBeenCalledTimes(1);
      expect(projection.Series[0].Data).toEqual(groupOther ? [100, 50] : [100]);
      expect(projection.TruncatedCategoryCount).toBe(2);
      expect(projection.OverflowCategoryIndex).toBe(groupOther ? 1 : -1);
      expect(projection.GrandTotal).toBe(150);
    } finally {
      build.mockRestore();
    }
  });

  it('P1-I: distinguishes real "Other" category (index 0) from synthetic overflow "Other" bucket (index 1) on drill-down', () => {
    const recordsWithRealOther = [
      { ID: 'r-other', DealName: 'Real Other Deal', Stage: 'Other', Amount: 100 },
      { ID: 'r-b', DealName: 'Deal B', Stage: 'B', Amount: 30 },
      { ID: 'r-c', DealName: 'Deal C', Stage: 'C', Amount: 20 },
    ];
    const fixture = RenderComponentFixture(ChartViewRendererComponent, {
      imports: [EntityViewerModule],
      setup: (_inst, ref) => {
        ref.setInput('entity', buildDealsEntity());
        ref.setInput('records', recordsWithRealOther);
        ref.setInput('config', {
          chartType: 'pie',
          categoryField: 'Stage',
          valueField: 'Amount',
          op: 'sum',
          sortBy: 'value_desc',
          topN: 1,
          groupOther: true,
        });
      },
    });
    const comp = fixture.componentInstance;

    expect(comp.Projection.Categories).toEqual(['Other', 'Other']);
    expect(comp.ThemedDonutSlices[0].Color).toBe('var(--mj-viz-1)');
    expect(comp.ThemedDonutSlices[1].Color).toBe('var(--mj-text-muted)');
    expect(comp.LegendEntries[0].IsOther).toBe(false);
    expect(comp.LegendEntries[1].IsOther).toBe(true);

    // 1. Clicking index 0 (real "Other") selects ONLY the real "Other" record
    comp.OnCategoryPointClick({
      CategoryIndex: 0,
      SeriesIndex: 0,
      Category: 'Other',
      SeriesName: 'Amount',
      Value: 100,
      Percent: null,
    });
    fixture.detectChanges();

    expect(comp.DrilldownRecords.map((r) => r['ID'])).toEqual(['r-other']);
    expect(comp.DrilldownTabs[0].accentColor).toBe('var(--mj-viz-1)');

    // 2. Clicking index 1 (synthetic overflow "Other") selects B and C via NOT IN ('Other')
    comp.OnCategoryPointClick({
      CategoryIndex: 1,
      SeriesIndex: 0,
      Category: 'Other',
      SeriesName: 'Amount',
      Value: 50,
      Percent: null,
    });
    fixture.detectChanges();

    expect(comp.DrilldownTabs).toHaveLength(2);
    expect(comp.DrilldownRecords.map((r) => r['ID'])).toEqual(['r-b', 'r-c']);
    expect(comp.DrilldownTabs[1].accentColor).toBe('var(--mj-text-muted)');
  });

  it('date-bucketed Combo Chart drill-down matches 2 rows for 2025-10 (primary bar + secondary line) and emits range SQL filter', () => {
    const ordersEntity = new EntityInfo({
      ID: 'E0000201-0000-0000-0000-000000000201',
      Name: 'Orders',
      Status: 'Active',
      BaseTable: 'Order',
      BaseView: 'vwOrders',
      Fields: [
        { ID: 'F1', Name: 'ID', Type: 'uniqueidentifier', AllowsNull: false, IsPrimaryKey: true },
        { ID: 'F2', Name: 'OrderDate', Type: 'date', AllowsNull: true, Sequence: 1 },
        { ID: 'F3', Name: 'Amount', Type: 'decimal', AllowsNull: false, Sequence: 2 },
      ],
    });
    const orderRecords = [
      { ID: 'o-oct-1', OrderDate: '2025-10-03T12:00:00Z', Amount: 100 },
      { ID: 'o-oct-2', OrderDate: '2025-10-28T00:00:00Z', Amount: 250 },
      { ID: 'o-nov-1', OrderDate: '2025-11-01T00:00:00Z', Amount: 400 },
    ];

    const fixture = RenderComponentFixture(ChartViewRendererComponent, {
      imports: [EntityViewerModule],
      setup: (_inst, ref) => {
        ref.setInput('entity', ordersEntity);
        ref.setInput('records', orderRecords);
        ref.setInput('config', {
          chartType: 'combo',
          categoryField: 'OrderDate',
          valueField: 'Amount',
          op: 'sum',
          secondaryValueField: 'Amount',
          secondaryOp: 'avg',
          dateBucket: 'month',
          showDataLabels: true,
        });
      },
    });
    const comp = fixture.componentInstance;
    const openGrid = Capture(comp.DrilldownToGridRequested);

    expect(comp.Projection.Categories).toEqual(['2025-10', '2025-11']);

    // 1. Primary bar click (AxisIndex: 0) on '2025-10' -> 2 matching rows (NOT 0!)
    comp.OnCategoryPointClick({
      CategoryIndex: 0,
      SeriesIndex: 0,
      Category: '2025-10',
      SeriesName: 'Amount',
      Value: 350,
      AxisIndex: 0,
    });
    fixture.detectChanges();

    expect(comp.DrilldownTabs).toHaveLength(1);
    expect(comp.DrilldownRecords).toHaveLength(2);
    expect(comp.DrilldownRecords.map((r) => r['ID'])).toEqual(['o-oct-1', 'o-oct-2']);
    expect(comp.BuildGridFilterSqlForTab(comp.DrilldownTabs[0])).toBe(
      "([OrderDate] >= '2025-10-01' AND [OrderDate] < '2025-11-01')"
    );

    // 2. Open as Grid Filter emits range SQL filter and DateRanges
    (Query(fixture, '[data-testid="chart-drilldown-open-grid-btn"]') as HTMLElement).click();
    expect(openGrid).toHaveLength(1);
    const gridReq = openGrid[0] as ChartDrilldownFilterRequest;
    expect(gridReq.SqlFilter).toBe("([OrderDate] >= '2025-10-01' AND [OrderDate] < '2025-11-01')");
    expect(gridReq.DateRanges).toEqual([
      { Field: 'OrderDate', Bucket: 'month', StartDate: '2025-10-01', EndExclusiveDate: '2025-11-01' },
    ]);

    // 3. Secondary line point click (AxisIndex: 1) on '2025-11' -> opens 2nd tab with 1 matching row
    comp.OnCategoryPointClick({
      CategoryIndex: 1,
      SeriesIndex: 1,
      Category: '2025-11',
      SeriesName: 'AVG(Amount)',
      Value: 400,
      AxisIndex: 1,
    });
    fixture.detectChanges();

    expect(comp.DrilldownTabs).toHaveLength(2);
    expect(comp.DrilldownRecords.map((r) => r['ID'])).toEqual(['o-nov-1']);
    expect(comp.BuildGridFilterSqlForTab(comp.DrilldownTabs[1])).toBe(
      "([OrderDate] >= '2025-11-01' AND [OrderDate] < '2025-12-01')"
    );
  });

  it('matches records and emits valid SQL range predicates across all 5 date buckets (day, week, month, quarter, year) and overflow Other', () => {
    const ordersEntity = new EntityInfo({
      ID: 'E0000202-0000-0000-0000-000000000202',
      Name: 'Orders',
      Status: 'Active',
      BaseTable: 'Order',
      BaseView: 'vwOrders',
      Fields: [
        { ID: 'F1', Name: 'ID', Type: 'uniqueidentifier', AllowsNull: false, IsPrimaryKey: true },
        { ID: 'F2', Name: 'OrderDate', Type: 'date', AllowsNull: true, Sequence: 1 },
        { ID: 'F3', Name: 'Amount', Type: 'decimal', AllowsNull: false, Sequence: 2 },
      ],
    });
    const orderRecords = [
      { ID: 'o1', OrderDate: '2025-10-14T08:00:00Z', Amount: 100 },
      { ID: 'o2', OrderDate: '2025-10-14T20:00:00Z', Amount: 200 },
      { ID: 'o3', OrderDate: '2025-10-17T10:00:00Z', Amount: 150 },
      { ID: 'o4', OrderDate: '2025-12-05T10:00:00Z', Amount: 300 },
      { ID: 'o5', OrderDate: '2026-01-15T10:00:00Z', Amount: 500 },
    ];

    const cases: Array<{ bucket: ChartDateBucket; category: string; expectedIds: string[]; expectedSql: string }> = [
      {
        bucket: 'day',
        category: '2025-10-14',
        expectedIds: ['o1', 'o2'],
        expectedSql: "([OrderDate] >= '2025-10-14' AND [OrderDate] < '2025-10-15')",
      },
      {
        bucket: 'week',
        category: '2025-10-13',
        expectedIds: ['o1', 'o2', 'o3'],
        expectedSql: "([OrderDate] >= '2025-10-13' AND [OrderDate] < '2025-10-20')",
      },
      {
        bucket: 'month',
        category: '2025-12',
        expectedIds: ['o4'],
        expectedSql: "([OrderDate] >= '2025-12-01' AND [OrderDate] < '2026-01-01')",
      },
      {
        bucket: 'quarter',
        category: '2025-Q4',
        expectedIds: ['o1', 'o2', 'o3', 'o4'],
        expectedSql: "([OrderDate] >= '2025-10-01' AND [OrderDate] < '2026-01-01')",
      },
      {
        bucket: 'year',
        category: '2025',
        expectedIds: ['o1', 'o2', 'o3', 'o4'],
        expectedSql: "([OrderDate] >= '2025-01-01' AND [OrderDate] < '2026-01-01')",
      },
    ];

    const fixture = RenderComponentFixture(ChartViewRendererComponent, {
      imports: [EntityViewerModule],
      setup: (_inst, ref) => {
        ref.setInput('entity', ordersEntity);
        ref.setInput('records', orderRecords);
        ref.setInput('config', {
          chartType: 'bar',
          categoryField: 'OrderDate',
          valueField: 'Amount',
          op: 'sum',
          dateBucket: 'day',
        });
      },
    });
    const comp = fixture.componentInstance;

    for (const c of cases) {
      comp.ClearDrilldown();
      fixture.componentRef.setInput('config', {
        chartType: 'bar',
        categoryField: 'OrderDate',
        valueField: 'Amount',
        op: 'sum',
        dateBucket: c.bucket,
      });
      fixture.detectChanges();

      const catIndex = comp.Projection.Categories.indexOf(c.category);
      expect(catIndex).toBeGreaterThanOrEqual(0);

      comp.OnCategoryPointClick({
        CategoryIndex: catIndex,
        SeriesIndex: 0,
        Category: c.category,
        SeriesName: 'Amount',
        Value: 1,
        Percent: null,
      });
      fixture.detectChanges();

      expect(comp.DrilldownRecords.map((r) => r['ID'])).toEqual(c.expectedIds);
      expect(comp.BuildGridFilterSqlForTab(comp.DrilldownTabs[0])).toBe(c.expectedSql);
    }

    // Overflow "Other" bucket with dateBucket='month' & topN=1 -> excludes top month ('2026-01' = 500) via NOT (...)
    comp.ClearDrilldown();
    fixture.componentRef.setInput('config', {
      chartType: 'bar',
      categoryField: 'OrderDate',
      valueField: 'Amount',
      op: 'sum',
      dateBucket: 'month',
      sortBy: 'value_desc',
      topN: 1,
      groupOther: true,
    });
    fixture.detectChanges();

    expect(comp.Projection.Categories).toEqual(['2026-01', 'Other']);
    comp.OnCategoryPointClick({
      CategoryIndex: 1,
      SeriesIndex: 0,
      Category: 'Other',
      SeriesName: 'Amount',
      Value: 750,
      Percent: null,
    });
    fixture.detectChanges();

    expect(comp.DrilldownRecords.map((r) => r['ID'])).toEqual(['o1', 'o2', 'o3', 'o4']);
    expect(comp.BuildGridFilterSqlForTab(comp.DrilldownTabs[0])).toBe(
      "NOT (([OrderDate] >= '2026-01-01' AND [OrderDate] < '2026-02-01'))"
    );
  });

  it('P1-11 & P1-12: emits timezone-aligned ISO instants for datetime buckets and negated DateRanges (no scalar neq) for date-bucketed Other across day/week/month/quarter/year', () => {
    const dtEntity = new EntityInfo({
      ID: 'E0000202-0000-0000-0000-000000000209',
      Name: 'Events',
      Status: 'Active',
      BaseTable: 'Event',
      BaseView: 'vwEvents',
      Fields: [
        { ID: 'F1', Name: 'ID', Type: 'uniqueidentifier', AllowsNull: false, IsPrimaryKey: true },
        { ID: 'F2', Name: 'OccurredAt', Type: 'datetimeoffset', AllowsNull: true, Sequence: 1 },
        { ID: 'F3', Name: 'Amount', Type: 'decimal', AllowsNull: false, Sequence: 2 },
      ],
    });
    const localStartIso = (y: number, m: number, d: number): string => new Date(y, m - 1, d, 0, 0, 0, 0).toISOString();

    const records = [
      { ID: 'e1', OccurredAt: new Date(2026, 2, 8, 12, 0, 0, 0).toISOString(), Amount: 900 },
      { ID: 'e2', OccurredAt: new Date(2026, 4, 15, 12, 0, 0, 0).toISOString(), Amount: 200 },
      { ID: 'e3', OccurredAt: new Date(2025, 7, 10, 12, 0, 0, 0).toISOString(), Amount: 100 },
    ];

    const fixture = RenderComponentFixture(ChartViewRendererComponent, {
      imports: [EntityViewerModule],
      setup: (_inst, ref) => {
        ref.setInput('entity', dtEntity);
        ref.setInput('records', records);
        ref.setInput('config', {
          chartType: 'bar',
          categoryField: 'OccurredAt',
          valueField: 'Amount',
          op: 'sum',
          dateBucket: 'day',
        });
      },
    });
    const comp = fixture.componentInstance;
    const emitted = Capture(comp.DrilldownToGridRequested);

    // P1-11: datetimeoffset day bucket emits exact local-midnight UTC ISO instant bounds
    const mar8Idx = comp.Projection.Categories.indexOf('2026-03-08');
    expect(mar8Idx).toBeGreaterThanOrEqual(0);
    comp.OnCategoryPointClick({
      CategoryIndex: mar8Idx,
      SeriesIndex: 0,
      Category: '2026-03-08',
      SeriesName: 'Amount',
      Value: 900,
      Percent: null,
    });
    fixture.detectChanges();
    comp.OnOpenDrilldownTabAsGridFilter(comp.DrilldownTabs[0]);
    expect(emitted).toHaveLength(1);
    expect(emitted[0].DateRanges).toEqual([
      {
        Field: 'OccurredAt',
        Bucket: 'day',
        StartDate: localStartIso(2026, 3, 8),
        EndExclusiveDate: localStartIso(2026, 3, 9),
      },
    ]);
    expect(emitted[0].SqlFilter).toBe(
      `([OccurredAt] >= '${localStartIso(2026, 3, 8)}' AND [OccurredAt] < '${localStartIso(2026, 3, 9)}')`
    );

    // P1-12: Date-bucketed "Other" emits negated DateRanges across day, week, month, quarter, year
    // and NEVER leaves raw date-bucket strings inside Filters[0].ExcludeValues!
    const bucketCases: Array<{ bucket: ChartDateBucket; expectedStart: string; expectedEnd: string }> = [
      { bucket: 'day', expectedStart: localStartIso(2026, 3, 8), expectedEnd: localStartIso(2026, 3, 9) },
      { bucket: 'week', expectedStart: localStartIso(2026, 3, 2), expectedEnd: localStartIso(2026, 3, 9) },
      { bucket: 'month', expectedStart: localStartIso(2026, 3, 1), expectedEnd: localStartIso(2026, 4, 1) },
      { bucket: 'quarter', expectedStart: localStartIso(2026, 1, 1), expectedEnd: localStartIso(2026, 4, 1) },
      { bucket: 'year', expectedStart: localStartIso(2026, 1, 1), expectedEnd: localStartIso(2027, 1, 1) },
    ];

    for (const c of bucketCases) {
      emitted.length = 0;
      comp.ClearDrilldown();
      fixture.componentRef.setInput('config', {
        chartType: 'bar',
        categoryField: 'OccurredAt',
        valueField: 'Amount',
        op: 'sum',
        dateBucket: c.bucket,
        sortBy: 'value_desc',
        topN: 1,
        groupOther: true,
      });
      fixture.detectChanges();

      const otherIdx = comp.Projection.Categories.indexOf('Other');
      expect(otherIdx).toBeGreaterThanOrEqual(0);
      comp.OnCategoryPointClick({
        CategoryIndex: otherIdx,
        SeriesIndex: 0,
        Category: 'Other',
        SeriesName: 'Amount',
        Value: 300,
        Percent: null,
      });
      fixture.detectChanges();

      comp.OnOpenDrilldownTabAsGridFilter(comp.DrilldownTabs[0]);
      expect(emitted).toHaveLength(1);
      expect(emitted[0].DateRanges).toEqual([
        {
          Field: 'OccurredAt',
          Bucket: c.bucket,
          StartDate: c.expectedStart,
          EndExclusiveDate: c.expectedEnd,
          Negate: true,
        },
      ]);
      expect(emitted[0].Filters[0].ExcludeValues).toBeUndefined();
    }
  });
});
