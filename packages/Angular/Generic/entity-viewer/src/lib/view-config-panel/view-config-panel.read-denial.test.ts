import { describe, it, expect, vi } from 'vitest';
import { SimpleChange, type ChangeDetectorRef } from '@angular/core';
import { EntityInfo, UserInfo, type IMetadataProvider } from '@memberjunction/core';
import { ViewConfigPanelComponent } from './view-config-panel.component';

/**
 * The column list the panel offers leaves out every column withheld from the current user: a field
 * field-level security denies, and a record-name template column withheld from them (D-11), which
 * is withheld even when the entity has field security off.
 */

type DenialKind = 'field-security' | 'record-name-template';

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
    ],
  });
  const deniedSet = new Set(denied);
  if (kind === 'field-security') {
    vi.spyOn(entity, 'GetDeniedReadFields').mockReturnValue(deniedSet);
  } else {
    Object.defineProperty(entity, 'HasRecordNameWithheldFieldsSurface', { get: () => true, configurable: true });
    vi.spyOn(entity, 'GetRecordNameWithheldFields').mockReturnValue(deniedSet);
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
  it.each<DenialKind>(['field-security', 'record-name-template'])('leaves a %s-withheld column out of the column list', (kind) => {
    const panel = openPanel(makeEntity(kind, ['recordname']));

    expect(panel.Columns.map((c) => c.fieldName)).toEqual(['AccountName', 'Status']);
  });
});
