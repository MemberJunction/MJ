import { describe, expect, it } from 'vitest';
import { EntityInfo } from '@memberjunction/core';
import { capture, query, renderComponentFixture } from '@memberjunction/ng-test-utils';
import { EntityViewerModule } from '../../../module';
import { CardsViewPropSheetComponent } from './cards-view-prop-sheet.component';

function makeCardsEntity(): EntityInfo {
  return new EntityInfo({
    ID: 'E-CRD-PS-01',
    Name: 'Products',
    DisplayName: 'Products',
    Fields: [
      { ID: 'F1', Name: 'ID', Type: 'uniqueidentifier', AllowsNull: false, IsPrimaryKey: true },
      { ID: 'F2', Name: 'Name', DisplayName: 'Name', Type: 'nvarchar', AllowsNull: false, IsNameField: true, Sequence: 1 },
      { ID: 'F3', Name: 'Category', DisplayName: 'Category', Type: 'nvarchar', AllowsNull: true, Sequence: 2 },
      { ID: 'F4', Name: 'Price', DisplayName: 'Price', Type: 'money', AllowsNull: true, Sequence: 3 },
    ],
  });
}

describe('CardsViewPropSheetComponent (DOM)', () => {
  it('renders layout, field roles, footer chips, and emits configChange', () => {
    const fixture = renderComponentFixture(CardsViewPropSheetComponent, {
      imports: [EntityViewerModule],
      setup: (c) => {
        c.entity = makeCardsEntity();
        c.config = { layout: 'magazine', showQuickActions: true, enableMultiSelect: false };
      },
    });

    expect(query(fixture, '[data-testid="cards-prop-sheet"]')).not.toBeNull();
    const emitted = capture(fixture.componentInstance.configChange);

    fixture.componentInstance.OnLayoutChange('masonry');
    fixture.componentInstance.ToggleFooterField('Price');
    expect(emitted.length).toBe(2);
    expect(emitted[0].layout).toBe('masonry');
    expect(emitted[1].footerFields).toEqual(['Price']);
  });
});
