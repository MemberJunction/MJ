import { describe, expect, it } from 'vitest';
import { EntityInfo } from '@memberjunction/core';
import { capture, query, queryAll, renderComponentFixture } from '@memberjunction/ng-test-utils';
import { EntityViewerModule } from '../../../module';
import { CalendarViewPropSheetComponent } from './calendar-view-prop-sheet.component';

function makeDateEntity(): EntityInfo {
  return new EntityInfo({
    ID: 'E-CAL-01',
    Name: 'Events',
    DisplayName: 'Events',
    Fields: [
      { ID: 'F1', Name: 'ID', Type: 'uniqueidentifier', AllowsNull: false, IsPrimaryKey: true },
      { ID: 'F2', Name: 'StartDate', DisplayName: 'Start Date', Type: 'datetime', AllowsNull: false, Sequence: 1 },
      { ID: 'F3', Name: 'EndDate', DisplayName: 'End Date', Type: 'datetime', AllowsNull: true, Sequence: 2 },
    ],
  });
}

describe('CalendarViewPropSheetComponent (DOM)', () => {
  it('renders date fields and mode selector and emits configChange when Patched', () => {
    const fixture = renderComponentFixture(CalendarViewPropSheetComponent, {
      imports: [EntityViewerModule],
      setup: (c) => {
        c.entity = makeDateEntity();
        c.config = { startFieldName: 'StartDate', mode: 'month' };
      },
    });
    const selects = queryAll(fixture, 'select.mj-input');
    expect(selects.length).toBe(3);

    const emitted = capture(fixture.componentInstance.configChange);
    fixture.componentInstance.Patch({ mode: 'week' });

    expect(emitted).toEqual([{ startFieldName: 'StartDate', mode: 'week' }]);
    const options = queryAll(fixture, 'option').map((el) => el.textContent?.trim());
    expect(options).toContain('Start Date');
    expect(query(fixture, '.calendar-prop-sheet')).not.toBeNull();
  });
});
