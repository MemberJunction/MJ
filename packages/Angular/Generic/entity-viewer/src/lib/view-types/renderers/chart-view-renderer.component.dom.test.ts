import { describe, expect, it, vi } from 'vitest';
import { By } from '@angular/platform-browser';
import { ComponentFixture } from '@angular/core/testing';
import { EntityInfo, IMetadataProvider, UserInfo } from '@memberjunction/core';
import { MJDropdownComponent } from '@memberjunction/ng-ui-components';
import { Capture, Query, RenderComponentFixture } from '@memberjunction/ng-test-utils';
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
    expect(selected).toHaveLength(1);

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
});
