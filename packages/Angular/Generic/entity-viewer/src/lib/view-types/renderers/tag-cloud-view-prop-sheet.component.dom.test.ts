import { describe, expect, it } from 'vitest';
import { EntityInfo } from '@memberjunction/core';
import { capture, query, queryAll, renderComponentFixture } from '@memberjunction/ng-test-utils';
import { EntityViewerModule } from '../../../module';
import { TagCloudViewPropSheetComponent } from './tag-cloud-view-prop-sheet.component';

function makeTagEntity(): EntityInfo {
  return new EntityInfo({
    ID: 'E-TAG-01',
    Name: 'Deals',
    DisplayName: 'Deals',
    Fields: [
      { ID: 'F1', Name: 'ID', Type: 'uniqueidentifier', AllowsNull: false, IsPrimaryKey: true },
      { ID: 'F2', Name: 'Tags', DisplayName: 'Tags', Type: 'nvarchar', AllowsNull: true, Sequence: 1 },
      { ID: 'F3', Name: 'Amount', DisplayName: 'Deal Amount', Type: 'money', AllowsNull: true, Sequence: 2 },
    ],
  });
}

describe('TagCloudViewPropSheetComponent (DOM)', () => {
  it('renders tag cloud controls and emits configChange on patch', () => {
    const fixture = renderComponentFixture(TagCloudViewPropSheetComponent, {
      imports: [EntityViewerModule],
      setup: (c) => {
        c.entity = makeTagEntity();
        c.config = { sourceMode: 'field', fieldName: 'Tags', weightOp: 'count', colorScheme: 'categorical' };
      },
    });

    expect(query(fixture, '[data-testid="tag-cloud-prop-sheet"]')).not.toBeNull();
    expect(queryAll(fixture, 'mj-dropdown').length).toBe(4);

    const emitted = capture(fixture.componentInstance.configChange);
    fixture.componentInstance.OnWeightOpChange('sum');

    expect(emitted.length).toBe(1);
    expect(emitted[0].weightOp).toBe('sum');
    expect(emitted[0].weightField).toBe('Amount');
  });
});
