import { describe, it, expect } from 'vitest';
import type { ChangeDetectorRef, SimpleChange } from '@angular/core';
import type { EntityInfo } from '@memberjunction/core';
import { EntityCardsComponent } from '../lib/entity-cards/entity-cards.component';

function mockEntity(): EntityInfo {
  const pkField = { Name: 'ID', IsPrimaryKey: true, TSType: 'string', Type: 'uniqueidentifier' };
  const nameField = { Name: 'Name', IsPrimaryKey: false, IsNameField: true, DefaultInView: true, TSType: 'string', Type: 'nvarchar', Sequence: 1 };
  return {
    ID: 'E1',
    Name: 'Items',
    DisplayNamePlural: 'Items',
    Fields: [pkField, nameField],
    PrimaryKeys: [pkField],
    FirstPrimaryKey: pkField,
    NameField: nameField,
  } as unknown as EntityInfo;
}

function makeComponent(): EntityCardsComponent {
  const cdr = { detectChanges: () => {}, markForCheck: () => {} } as unknown as ChangeDetectorRef;
  return new EntityCardsComponent(cdr);
}

function change(previousValue: unknown, currentValue: unknown): SimpleChange {
  return { previousValue, currentValue, firstChange: false, isFirstChange: () => false } as SimpleChange;
}

describe('EntityCardsComponent — thin <mj-card-gallery> input/selection syncing', () => {
  it('converts camelCase CardTemplate into L0 PascalCase DisplayCardTemplate', () => {
    const component = makeComponent();
    component.entity = mockEntity();
    component.records = [{ ID: 'a', Name: 'Alpha' }];
    component.CardTemplate = {
      titleFields: ['Name'],
      subtitleField: 'Status',
      descriptionField: 'Desc',
      displayFields: [{ name: 'Amount', type: 'number', label: 'Amount' }],
      thumbnailFields: ['AvatarURL'],
      badgeField: 'Priority',
    };
    component.ngOnInit();

    expect(component.DisplayCardTemplate).toEqual({
      TitleFields: ['Name'],
      SubtitleField: 'Status',
      DescriptionField: 'Desc',
      DisplayFields: [{ Name: 'Amount', Type: 'number', Label: 'Amount' }],
      ThumbnailFields: ['AvatarURL'],
      BadgeField: 'Priority',
    });
  });

  it('syncs single-select selectedRecordId into SelectedKeys without recreating records', () => {
    const component = makeComponent();
    component.entity = mockEntity();
    component.records = [{ ID: 'a', Name: 'Alpha' }, { ID: 'b', Name: 'Bravo' }];
    component.ngOnInit();
    expect(component.SelectedKeys).toEqual([]);

    component.selectedRecordId = 'ID|b';
    component.ngOnChanges({ selectedRecordId: change(null, 'ID|b') });
    expect(component.SelectedKeys).toEqual(['ID|b']);

    component.selectedRecordId = null;
    component.ngOnChanges({ selectedRecordId: change('ID|b', null) });
    expect(component.SelectedKeys).toEqual([]);
  });

  it('syncs multi-select MultiSelectedIds when EnableMultiSelect is true', () => {
    const component = makeComponent();
    component.entity = mockEntity();
    component.records = [{ ID: 'a', Name: 'Alpha' }, { ID: 'b', Name: 'Bravo' }];
    component.EnableMultiSelect = true;
    component.MultiSelectedIds = new Set(['ID|a', 'ID|b']);
    component.ngOnInit();

    expect(component.SelectedKeys).toEqual(['ID|a', 'ID|b']);
    expect(component.GalleryConfig.enableMultiSelect).toBe(true);
  });

  it('produces MJ composite PK strings via RowKeyFn and falls back when no entity is set', () => {
    const component = makeComponent();
    component.entity = mockEntity();
    expect(component.RowKeyFn({ ID: 'a', Name: 'Alpha' }, 0)).toBe('ID|a');

    component.entity = null;
    expect(component.RowKeyFn({ ID: 'a', Name: 'Alpha' }, 2)).toBe('record_2');
  });
});
