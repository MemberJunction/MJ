import { describe, expect, it } from 'vitest';
import { EntityInfo } from '@memberjunction/core';
import { capture, query, renderComponentFixture } from '@memberjunction/ng-test-utils';
import { EntityViewerModule } from '../../../module';
import { ChartViewPropSheetComponent } from './chart-view-prop-sheet.component';

function makeSalesEntity(): EntityInfo {
  return new EntityInfo({
    ID: 'E-CHT-01',
    Name: 'Deals',
    DisplayName: 'Deals',
    Fields: [
      { ID: 'F1', Name: 'ID', Type: 'uniqueidentifier', AllowsNull: false, IsPrimaryKey: true },
      { ID: 'F2', Name: 'Stage', Type: 'nvarchar', Length: 50, AllowsNull: false, Sequence: 1 },
      { ID: 'F3', Name: 'Amount', Type: 'decimal', AllowsNull: true, Sequence: 2 },
    ],
  });
}

describe('ChartViewPropSheetComponent (DOM)', () => {
  it('renders chart config selectors and emits configChange on selection change', () => {
    const fixture = renderComponentFixture(ChartViewPropSheetComponent, {
      imports: [EntityViewerModule],
      setup: (c) => {
        c.entity = makeSalesEntity();
        c.config = { chartType: 'bar', categoryField: 'Stage', op: 'count' };
      },
    });
    expect(query(fixture, '[data-testid="chart-type-select"]')).not.toBeNull();
    expect(query(fixture, '[data-testid="chart-category-field-select"]')).not.toBeNull();
    expect(query(fixture, '[data-testid="chart-op-select"]')).not.toBeNull();

    const emitted = capture(fixture.componentInstance.configChange);
    fixture.componentInstance.Patch({ chartType: 'donut', op: 'sum', valueField: 'Amount' });

    expect(emitted[0]).toMatchObject({ chartType: 'donut', op: 'sum', valueField: 'Amount' });
  });
});
