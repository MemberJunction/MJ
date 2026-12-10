import { beforeEach, describe, expect, it, vi } from 'vitest';
import { By } from '@angular/platform-browser';
import { ComponentFixture } from '@angular/core/testing';
import { EntityInfo, IMetadataProvider, UserInfo } from '@memberjunction/core';
import { UserInfoEngine } from '@memberjunction/core-entities';
import { MJDropdownComponent, MJSplitPaneComponent } from '@memberjunction/ng-ui-components';
import { Capture, Query, QueryAll, RenderComponentFixture } from '@memberjunction/ng-test-utils';
import { EntityViewerModule } from '../../../module';
import { ChartViewConfig } from './chart-view-prop-sheet.component';
import { ChartViewRendererComponent } from './chart-view-renderer.component';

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
    fixture.componentInstance.OnDrilldownRowClick({ row: DEAL_RECORDS[0] } as never);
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
    expect(Query(fixture, 'mj-donut-chart')).not.toBeNull();
    expect(Query(fixture, 'mj-bar-chart')).toBeNull();
  });
});
