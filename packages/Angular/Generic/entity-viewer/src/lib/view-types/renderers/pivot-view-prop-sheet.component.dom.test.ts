import { describe, expect, it } from 'vitest';
import { EntityInfo } from '@memberjunction/core';
import { capture, query, renderComponentFixture } from '@memberjunction/ng-test-utils';
import { EntityViewerModule } from '../../../module';
import { PivotViewPropSheetComponent } from './pivot-view-prop-sheet.component';

function makePivotEntity(): EntityInfo {
  return new EntityInfo({
    ID: 'E-PIV-01',
    Name: 'Orders',
    DisplayName: 'Orders',
    Fields: [
      { ID: 'F1', Name: 'ID', Type: 'uniqueidentifier', AllowsNull: false, IsPrimaryKey: true },
      { ID: 'F2', Name: 'Region', Type: 'nvarchar', Length: 100, AllowsNull: false, Sequence: 1 },
      { ID: 'F3', Name: 'Quarter', Type: 'nvarchar', Length: 20, AllowsNull: false, Sequence: 2 },
      { ID: 'F4', Name: 'Total', Type: 'decimal', AllowsNull: true, Sequence: 3 },
    ],
  });
}

describe('PivotViewPropSheetComponent (DOM)', () => {
  it('renders dimension and metric selects and emits configChange on metric update', () => {
    const fixture = renderComponentFixture(PivotViewPropSheetComponent, {
      imports: [EntityViewerModule],
      setup: (c) => {
        c.entity = makePivotEntity();
        c.config = { rowFields: ['Region'], columnFields: ['Quarter'], values: [{ field: 'Total', op: 'sum' }] };
      },
    });
    expect(query(fixture, '[data-testid="pivot-row-field-select"]')).not.toBeNull();
    expect(query(fixture, '[data-testid="pivot-column-field-select"]')).not.toBeNull();
    expect(query(fixture, '[data-testid="pivot-op-select"]')).not.toBeNull();

    const emitted = capture(fixture.componentInstance.configChange);
    fixture.componentInstance.UpdateSingleRowField('Quarter');

    expect(emitted[0]).toMatchObject({ rowFields: ['Quarter'] });
  });
});
