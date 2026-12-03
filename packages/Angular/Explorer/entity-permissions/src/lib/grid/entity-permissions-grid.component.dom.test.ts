import { describe, it, expect } from 'vitest';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { query, queryAll, text } from '@memberjunction/ng-test-utils';
import { createFakeProvider } from '@memberjunction/ng-test-utils';
import { EntityPermissionsGridComponent } from './entity-permissions-grid.component';
import { EntityPermissionsModule } from '../module';

/**
 * DOM coverage for <mj-entity-permissions-grid> — a Read/Create/Update/Delete permission matrix.
 * It loads through `[Provider]` (`ProviderToUse.Roles` to resolve the role filter + a `RunView`
 * for the saved permissions), so specs supply a `createFakeProvider` with a `roles` catalog and
 * canned permission rows. Tested in `Mode='Role'` so each row shows `permission.Entity` directly
 * (the `Mode='Entity'` path resolves role names and auto-creates missing rows — out of scope here).
 *
 * Explicit CD (`detectChanges(false)` + post-flush `markForCheck`) is used because `Refresh()`
 * toggles `isLoading` across an `await` and the component mutates plain properties (no signals).
 */

interface PermRow {
  Entity: string;
  RoleID: string;
  CanRead: boolean;
  CanCreate: boolean;
  CanUpdate: boolean;
  CanDelete: boolean;
}
const PERMS: PermRow[] = [
  { Entity: 'Accounts', RoleID: 'r1', CanRead: true, CanCreate: false, CanUpdate: false, CanDelete: false },
  { Entity: 'Users', RoleID: 'r1', CanRead: true, CanCreate: true, CanUpdate: false, CanDelete: false },
];

async function render(): Promise<ComponentFixture<EntityPermissionsGridComponent>> {
  TestBed.configureTestingModule({ imports: [EntityPermissionsModule] });
  const fixture = TestBed.createComponent(EntityPermissionsGridComponent);
  const provider = createFakeProvider<PermRow>({ runViewResults: PERMS, roles: [{ Name: 'Admin', ID: 'r1' }] });
  fixture.componentRef.setInput('Provider', provider);
  fixture.componentRef.setInput('Mode', 'Role');
  fixture.componentRef.setInput('RoleName', 'Admin');
  fixture.detectChanges(false); // ngOnInit → async load; skip strict checkNoChanges (isLoading flips)
  await new Promise((r) => setTimeout(r, 0));
  fixture.componentRef.changeDetectorRef.markForCheck(); // plain-property mutation → force render
  fixture.detectChanges(false);
  return fixture;
}

describe('EntityPermissionsGridComponent (DOM)', () => {
  it('renders the Read/Create/Update/Delete permission column headers', async () => {
    const headers = queryAll(await render(), 'thead th').map((th) => th.textContent?.trim());
    expect(headers).toEqual(expect.arrayContaining(['Read', 'Create', 'Update', 'Delete']));
  });

  it("shows the 'Entity' left-column header in Role mode", async () => {
    const headers = queryAll(await render(), 'thead th').map((th) => th.textContent?.trim());
    expect(headers).toContain('Entity');
    expect(headers).not.toContain('Role');
  });

  it('renders one row per loaded permission, each with four checkboxes', async () => {
    const fixture = await render();
    const rows = queryAll(fixture, 'tbody tr');
    expect(rows.length).toBe(PERMS.length);
    expect((rows[0] as HTMLElement).querySelectorAll('input[type="checkbox"]').length).toBe(4);
  });

  it('renders the entity name in each permission row (Role mode)', async () => {
    const fixture = await render();
    const rowText = queryAll(fixture, 'tbody tr').map((r) => r.textContent ?? '');
    expect(rowText.some((t) => t.includes('Accounts'))).toBe(true);
    expect(rowText.some((t) => t.includes('Users'))).toBe(true);
  });

  it('disables Save and Cancel while there are no dirty edits', async () => {
    const fixture = await render();
    const buttons = queryAll(fixture, 'button');
    const save = buttons.find((b) => b.textContent?.includes('Save')) as HTMLButtonElement;
    const cancel = buttons.find((b) => b.textContent?.includes('Cancel')) as HTMLButtonElement;
    expect(save.disabled).toBe(true);
    expect(cancel.disabled).toBe(true);
  });

  it('renders RLS enforcement-layer badges with hover reasons and stops click propagation so cells do not toggle', async () => {
    TestBed.resetTestingModule();
    TestBed.configureTestingModule({ imports: [EntityPermissionsModule] });
    const fixture = TestBed.createComponent(EntityPermissionsGridComponent);
    const filterNativeId = '11111111-1111-4111-8111-111111111111';
    const filterAppId = '22222222-2222-4222-8222-222222222222';
    const provider = createFakeProvider<Record<string, unknown>>({
      runViewResults: [
        {
          Entity: 'MJ: Conversations',
          RoleID: 'r1',
          CanRead: true,
          ReadRLSFilterID: filterNativeId,
          CanCreate: false,
          CanUpdate: true,
          UpdateRLSFilterID: filterAppId,
          CanDelete: false,
        },
      ],
      roles: [{ Name: 'UI', ID: 'r1' }],
    });
    Object.defineProperty(provider, 'RowLevelSecurityFilters', {
      value: [
        {
          ID: filterNativeId,
          Name: 'Own Conversations',
          EnforcementLayer: 'Native',
          EnforcementAnalysis: JSON.stringify({
            Platforms: { sqlserver: { Layer: 'Native', Reasons: [] }, postgresql: { Layer: 'Native', Reasons: [] } },
          }),
        },
        {
          ID: filterAppId,
          Name: 'Legacy Filter',
          EnforcementLayer: 'Application',
          EnforcementAnalysis: JSON.stringify({
            Platforms: { postgresql: { Layer: 'Application', Reasons: ['Unmapped token'] } },
          }),
        },
      ],
      configurable: true,
    });
    fixture.componentRef.setInput('Provider', provider);
    fixture.componentRef.setInput('Mode', 'Role');
    fixture.componentRef.setInput('RoleName', 'UI');
    fixture.detectChanges(false);
    await new Promise((r) => setTimeout(r, 0));
    fixture.componentRef.changeDetectorRef.markForCheck();
    fixture.detectChanges(false);

    const badges = queryAll(fixture, '[data-testid="rls-cell-badge"]') as HTMLElement[];
    expect(badges.length).toBe(2);
    expect(badges[0].textContent?.trim()).toBe('Native');
    expect(badges[0].className).toContain('rls-grid-badge--native');
    expect(badges[1].textContent?.trim()).toContain('Application');
    expect(badges[1].className).toContain('rls-grid-badge--application');
    expect(badges[1].getAttribute('title')).toContain('Unmapped token');

    // Clicking a badge must NOT flip the parent permission cell checkbox
    const permBefore = fixture.componentInstance.Permissions[0].CanRead;
    badges[0].click();
    fixture.detectChanges(false);
    expect(fixture.componentInstance.Permissions[0].CanRead).toBe(permBefore);
  });
});
