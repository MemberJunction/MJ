import { describe, it, expect } from 'vitest';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { queryAll } from '@memberjunction/ng-test-utils';
import { createFakeProvider } from '@memberjunction/ng-test-utils';
import { EntityInfo } from '@memberjunction/core';
import { FieldPermissionsGridComponent } from './field-permissions-grid.component';
import { EntityPermissionsModule } from '../module';

/**
 * DOM coverage for <mj-field-permissions-grid> — the fields × roles × R/U/C tri-state matrix.
 *
 * What is pinned here: the managed role-column default (roles with rules), the R│U│C subheader
 * structure, tri-state glyph rendering from stored rows, the linked-dash treatment of write verbs
 * gated behind Read = Allow, the locked rendering of unrestrictable fields, and the tri-state
 * popover opened by an in-place edit of an EXISTING row (which needs no entity factory). Phantom
 * materialization and the TransactionGroup save are working-set/class concerns covered elsewhere.
 */

const ENTITY_ID = 'E0000000-0000-0000-0000-000000000001';
const ID_FIELD = 'F0000000-0000-0000-0000-000000000001';
const VALUE_FIELD = 'F0000000-0000-0000-0000-000000000002';
const NOTES_FIELD = 'F0000000-0000-0000-0000-000000000003';

const UI_ROLE = 'A0000000-0000-0000-0000-000000000001';
const RESTRICTED_ROLE = 'A0000000-0000-0000-0000-000000000002';
const UNUSED_ROLE = 'A0000000-0000-0000-0000-000000000003';

/** EFP-shaped rows: structurally what the working set reads off an entity object. */
function permRow(fieldID: string, roleID: string, read: string, update: string = 'No Access', create: string = 'No Access') {
  return {
    ID: `p-${fieldID}-${roleID}`,
    EntityFieldID: fieldID,
    RoleID: roleID,
    ReadAccess: read,
    UpdateAccess: update,
    CreateAccess: create,
    Dirty: false,
    Revert: () => undefined,
  };
}

const STORED_ROWS = [
  permRow(VALUE_FIELD, UI_ROLE, 'Allow', 'Allow', 'Allow'),
  permRow(VALUE_FIELD, RESTRICTED_ROLE, 'Deny'),
  permRow(NOTES_FIELD, UI_ROLE, 'Allow'),
];

function buildEntity(): EntityInfo {
  const fields = [
    { ID: ID_FIELD, Name: 'ID', IsPrimaryKey: true, AllowUpdateAPI: true },
    { ID: VALUE_FIELD, Name: 'ContractValue', IsPrimaryKey: false, AllowUpdateAPI: true },
    { ID: NOTES_FIELD, Name: 'Notes', IsPrimaryKey: false, AllowUpdateAPI: true },
  ];
  return new EntityInfo({
    ID: ENTITY_ID,
    Name: 'Contracts',
    SchemaName: 'flsdemo',
    BaseTable: 'Contract',
    BaseView: 'vwContracts',
    EnableFieldLevelSecurity: true,
    Permissions: [],
    Fields: fields.map((f, i) => ({
      ...f,
      EntityID: ENTITY_ID,
      Sequence: i + 1,
      Entity: 'Contracts',
      Type: 'nvarchar',
      EntityFieldPermissions: [],
    })),
  });
}

async function render(readOnly = false): Promise<ComponentFixture<FieldPermissionsGridComponent>> {
  TestBed.configureTestingModule({ imports: [EntityPermissionsModule] });
  const fixture = TestBed.createComponent(FieldPermissionsGridComponent);
  const entity = buildEntity();
  const provider = createFakeProvider({
    runViewResults: STORED_ROWS,
    entityByName: (name) => (name === 'Contracts' ? entity : undefined),
    roles: [
      { ID: UI_ROLE, Name: 'UI' },
      { ID: RESTRICTED_ROLE, Name: 'FLS Demo Restricted' },
      { ID: UNUSED_ROLE, Name: 'Auditors' },
    ],
  });
  fixture.componentRef.setInput('Provider', provider);
  fixture.componentRef.setInput('ReadOnly', readOnly);
  fixture.componentRef.setInput('EntityName', 'Contracts');
  fixture.detectChanges(false); // async Refresh() flips IsLoading across an await
  await new Promise((r) => setTimeout(r, 0));
  fixture.componentRef.changeDetectorRef.markForCheck();
  fixture.detectChanges(false);
  return fixture;
}

describe('FieldPermissionsGridComponent (DOM)', () => {
  it('defaults visible role columns to roles carrying rules, with the rest behind Add role', async () => {
    const fixture = await render();
    const roleHeaders = queryAll(fixture, 'th.fp-th-role').map((th) => th.textContent?.trim());
    expect(roleHeaders).toEqual(['UI', 'FLS Demo Restricted']);
    const addRole = queryAll(fixture, '.fp-add-role button').map((b) => b.textContent ?? '').join(' ');
    expect(addRole).toContain('Add role');
    expect(addRole).toContain('1 more');
  });

  it('renders Read, Update and Create subheaders per visible role', async () => {
    const verbs = queryAll(await render(), 'th.fp-th-verb').map((th) => th.textContent?.trim());
    expect(verbs).toEqual(['Read', 'Update', 'Create', 'Read', 'Update', 'Create']);
  });

  it('renders tri-state glyphs from stored rows (check = Allow, xmark = Deny)', async () => {
    const fixture = await render();
    const valueRow = queryAll(fixture, 'tbody tr').find((r) => r.textContent?.includes('ContractValue')) as HTMLElement;
    expect(valueRow.querySelectorAll('.fp-cell--allow i.fa-check').length).toBe(3); // UI: R/U/C
    expect(valueRow.querySelectorAll('.fp-cell--deny i.fa-xmark').length).toBe(1); // Restricted: R
  });

  it('renders write verbs as linked dashes where Read is not Allow', async () => {
    const fixture = await render();
    const valueRow = queryAll(fixture, 'tbody tr').find((r) => r.textContent?.includes('ContractValue')) as HTMLElement;
    // Restricted role: Read=Deny gates U and C
    expect(valueRow.querySelectorAll('.fp-cell--linked').length).toBe(2);
    expect((valueRow.querySelector('.fp-cell--linked') as HTMLElement).title).toBe('Set Read to Allow first — Update and Create need Read');
  });

  it('groups unrestrictable fields at the bottom, locked with an explanation', async () => {
    const fixture = await render();
    const rows = queryAll(fixture, 'tbody tr').map((r) => r.textContent ?? '');
    const lockedRow = queryAll(fixture, 'tr.fp-row--locked');
    expect(lockedRow.length).toBe(1);
    expect(lockedRow[0].textContent).toContain('ID');
    expect(lockedRow[0].textContent).toContain('Primary key — cannot be restricted');
    // locked row renders after the editable fields
    expect(rows[rows.length - 1]).toContain('Primary key');
  });

  it('opens the tri-state popover on an editable cell, with the Deny-wins footnote', async () => {
    const fixture = await render();
    const valueRow = queryAll(fixture, 'tbody tr').find((r) => r.textContent?.includes('ContractValue')) as HTMLElement;
    (valueRow.querySelector('.fp-cell--deny') as HTMLButtonElement).click();
    fixture.detectChanges(false);

    const menu = valueRow.querySelector('.fp-cell-menu') as HTMLElement;
    expect(menu).toBeTruthy();
    const items = Array.from(menu.querySelectorAll('.fp-menu__item')).map((b) => b.textContent?.trim());
    expect(items?.[0]).toContain('Allow');
    expect(items?.[1]).toContain('Deny');
    expect(items?.[2]).toContain('No Access');
    expect(menu.textContent).toContain("Deny beats every Allow across a user's roles.");
  });

  it('marks an edited cell dirty and reports the pending count', async () => {
    const fixture = await render();
    const counts: number[] = [];
    fixture.componentInstance.PendingCountChanged.subscribe((n: number) => counts.push(n));

    const valueRow = queryAll(fixture, 'tbody tr').find((r) => r.textContent?.includes('ContractValue')) as HTMLElement;
    (valueRow.querySelector('.fp-cell--deny') as HTMLButtonElement).click();
    fixture.detectChanges(false);
    const noAccess = Array.from(valueRow.querySelectorAll('.fp-menu__item')).find((b) => b.textContent?.includes('No Access')) as HTMLButtonElement;
    noAccess.click();
    await new Promise((r) => setTimeout(r, 0));
    fixture.componentRef.changeDetectorRef.markForCheck();
    fixture.detectChanges(false);

    expect(counts).toContain(1);
    expect(queryAll(fixture, '.fp-cell--dirty').length).toBe(1);
    expect(fixture.componentInstance.PendingChanges[0]).toMatchObject({ FieldName: 'ContractValue', From: 'Deny', To: 'No Access' });
  });

  it('does not open the editor on any cell when read-only', async () => {
    const fixture = await render(true);
    const valueRow = queryAll(fixture, 'tbody tr').find((r) => r.textContent?.includes('ContractValue')) as HTMLElement;
    const cells = Array.from(valueRow.querySelectorAll('button.fp-cell')) as HTMLButtonElement[];
    expect(cells.length).toBeGreaterThan(0);
    expect(cells.every((c) => c.disabled)).toBe(true);
    expect(valueRow.querySelector('.fp-cell--editable')).toBeNull();

    const field = fixture.componentInstance.Entity!.Fields.find((f) => f.Name === 'ContractValue')!;
    fixture.componentInstance.ToggleCellMenu(field, RESTRICTED_ROLE, 'ReadAccess');
    fixture.detectChanges(false);
    expect(valueRow.querySelector('.fp-cell-menu')).toBeNull();
  });
});
