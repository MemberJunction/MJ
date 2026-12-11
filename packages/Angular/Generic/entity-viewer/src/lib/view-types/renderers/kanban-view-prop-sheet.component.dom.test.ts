import { describe, expect, it } from 'vitest';
import { EntityInfo } from '@memberjunction/core';
import { capture, query, renderComponentFixture } from '@memberjunction/ng-test-utils';
import { EntityViewerModule } from '../../../module';
import { KanbanViewPropSheetComponent } from './kanban-view-prop-sheet.component';

function makeKanbanEntity(): EntityInfo {
  return new EntityInfo({
    ID: 'E-KNB-01',
    Name: 'Tasks',
    DisplayName: 'Tasks',
    Fields: [
      { ID: 'F1', Name: 'ID', Type: 'uniqueidentifier', AllowsNull: false, IsPrimaryKey: true },
      { ID: 'F2', Name: 'Title', Type: 'nvarchar', Length: 200, AllowsNull: false, IsNameField: true, Sequence: 1 },
      {
        ID: 'F3',
        Name: 'Status',
        Type: 'nvarchar',
        Length: 40,
        AllowsNull: false,
        ValueListType: 'List',
        EntityFieldValues: [{ Value: 'Open' }, { Value: 'Done' }],
        Sequence: 2,
      },
    ],
  });
}

describe('KanbanViewPropSheetComponent (DOM)', () => {
  it('renders grouping and display field selects and emits configChange', () => {
    const fixture = renderComponentFixture(KanbanViewPropSheetComponent, {
      imports: [EntityViewerModule],
      setup: (c) => {
        c.entity = makeKanbanEntity();
        c.config = { groupByField: 'Status', titleField: 'Title' };
      },
    });
    expect(query(fixture, '[data-testid="kanban-group-field-select"]')).not.toBeNull();
    expect(query(fixture, '[data-testid="kanban-title-field-select"]')).not.toBeNull();
    expect(query(fixture, '[data-testid="kanban-subtitle-field-select"]')).not.toBeNull();
    expect(query(fixture, '[data-testid="kanban-badge-field-select"]')).not.toBeNull();

    const emitted = capture(fixture.componentInstance.configChange);
    fixture.componentInstance.Patch({ sortDirection: 'desc' });
    fixture.detectChanges();

    expect(emitted).toEqual([{ groupByField: 'Status', titleField: 'Title', sortDirection: 'desc' }]);
  });
});
