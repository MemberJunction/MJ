import { describe, it, expect, vi } from 'vitest';
import { SimpleChange, type ChangeDetectorRef } from '@angular/core';
import { EntityInfo, UserInfo, type IMetadataProvider } from '@memberjunction/core';
import { ViewConfigPanelComponent } from './view-config-panel.component';

/**
 * The column list the panel offers leaves out every column withheld from the current user: a field
 * field-level security denies, and a declared column withheld from them, which
 * is withheld even when the entity has field security off.
 */

type DenialKind = 'field-security' | 'declared-column';

const ENTITY_ID = '7a1c0e52-4f7b-4c1e-9d2a-3b5e8f6a1c01';

function makeEntity(kind: DenialKind, denied: string[]): EntityInfo {
  const entity = new EntityInfo({
    ID: ENTITY_ID,
    Name: 'Accounts',
    BaseView: 'vwAccounts',
    EnableFieldLevelSecurity: kind === 'field-security',
    Fields: [
      { ID: 'f1', EntityID: ENTITY_ID, Sequence: 1, Name: 'AccountName', Type: 'nvarchar', DefaultInView: true },
      { ID: 'f2', EntityID: ENTITY_ID, Sequence: 2, Name: 'Status', Type: 'nvarchar', DefaultInView: true },
      { ID: 'f3', EntityID: ENTITY_ID, Sequence: 3, Name: 'RecordName', Type: 'nvarchar', DefaultInView: true },
      { ID: 'f4', EntityID: ENTITY_ID, Sequence: 4, Name: 'StartDate', Type: 'datetime' },
      { ID: 'f5', EntityID: ENTITY_ID, Sequence: 5, Name: 'EndDate', Type: 'datetime' },
    ],
  });
  const deniedSet = new Set(denied);
  if (kind === 'field-security') {
    vi.spyOn(entity, 'GetDeniedReadFields').mockReturnValue(deniedSet);
  } else {
    Object.defineProperty(entity, 'HasDeclaredColumns', { get: () => true, configurable: true });
    vi.spyOn(entity, 'GetDeclaredColumnWithheldFields').mockReturnValue(deniedSet);
  }
  return entity;
}

function openPanel(entity: EntityInfo): ViewConfigPanelComponent {
  const cdr: Partial<ChangeDetectorRef> = { detectChanges: vi.fn(), markForCheck: vi.fn() };
  const panel = new ViewConfigPanelComponent(cdr as ChangeDetectorRef);
  const user = new UserInfo(undefined, { ID: '7a1c0e52-4f7b-4c1e-9d2a-3b5e8f6a1c02', Name: 'Reader', Type: 'User' });
  const provider: Partial<IMetadataProvider> = { CurrentUser: user };
  panel.Provider = provider as IMetadataProvider;
  panel.Entity = entity;
  panel.ViewEntity = null;
  panel.IsOpen = true;
  panel.ngOnChanges({ IsOpen: new SimpleChange(false, true, false) });
  return panel;
}

describe('ViewConfigPanelComponent — columns withheld from the current user', () => {
  it.each<DenialKind>(['field-security', 'declared-column'])('leaves a %s-withheld column out of the column list', (kind) => {
    const panel = openPanel(makeEntity(kind, ['recordname']));

    expect(panel.Columns.map((c) => c.fieldName)).toEqual(['AccountName', 'Status', 'StartDate', 'EndDate']);
  });

  it.each<DenialKind>(['field-security', 'declared-column'])('offers no %s-withheld column to sort by, for the timeline or to the aggregate dialog, since the server refuses the query', (kind) => {
    const panel = openPanel(makeEntity(kind, ['recordname', 'enddate']));

    expect(panel.SortableFields.map((f) => f.Name)).toEqual(['AccountName', 'Status', 'StartDate']);
    expect(panel.AvailableDateFields.map((f) => f.Name)).toEqual(['StartDate']);
    expect([...panel.DeniedFields].sort()).toEqual(['enddate', 'recordname']);
  });
});
