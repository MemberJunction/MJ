import { describe, expect, it, vi } from 'vitest';
import { By } from '@angular/platform-browser';
import { ComponentFixture } from '@angular/core/testing';
import { EntityInfo, IMetadataProvider, UserInfo } from '@memberjunction/core';
import { MJDropdownComponent } from '@memberjunction/ng-ui-components';
import { Capture, Query, QueryAll, RenderComponentFixture } from '@memberjunction/ng-test-utils';
import { EntityViewerModule } from '../../../module';
import { PivotViewConfig } from './pivot-view-prop-sheet.component';
import { PivotViewRendererComponent } from './pivot-view-renderer.component';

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
  it('renders 2D matrix rows, column headers, row totals, and grand total', () => {
    const fixture = renderPivot();
    const table = Query(fixture, '[data-testid="pivot-matrix-table"]');
    expect(table).not.toBeNull();

    const rowLabels = QueryAll(fixture, 'tbody .pivot-row-label').map((el) => el.textContent?.trim());
    expect(rowLabels).toEqual(['East', 'West']);

    const grandTotalText = Query(fixture, '.pivot-grand-total-cell')?.textContent?.trim();
    expect(grandTotalText).toBe('750');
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
    expect(selected.length).toBeGreaterThan(0);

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
});
