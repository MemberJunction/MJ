/**
 * Saving the entity-permission grid must tell the user what happened. It used to ignore every
 * Save() and the group's Submit(), so a refused change looked exactly like a saved one.
 */
import { describe, it, expect, vi } from 'vitest';
import { EntityPermissionsGridComponent } from './entity-permissions-grid.component';

interface FakePermission {
  RoleID: string;
  Entity: string;
  TransactionGroup: unknown;
  LatestResult: { CompleteMessage: string } | null;
  Save: ReturnType<typeof vi.fn>;
}

interface SaveHost {
  Mode: 'Entity' | 'Role';
  Permissions: FakePermission[];
  Provider: unknown;
  SaveStatus: { Success: boolean; Message: string } | null;
  cdr: { markForCheck(): void };
  PendingCountChanged: { emit(count: number): void };
  IsPermissionReallyDirty(p: FakePermission): boolean;
  GetRoleName(roleID: string): string;
  SavePermissions(): Promise<boolean>;
}

function permission(roleID: string, saveReturns: boolean, message = ''): FakePermission {
  return {
    RoleID: roleID,
    Entity: 'Employees',
    TransactionGroup: null,
    LatestResult: message ? { CompleteMessage: message } : null,
    Save: vi.fn().mockResolvedValue(saveReturns),
  };
}

function makeGrid(permissions: FakePermission[], submitReturns: boolean) {
  const tg = { Submit: vi.fn().mockResolvedValue(submitReturns) };
  const c = Object.create(EntityPermissionsGridComponent.prototype) as SaveHost;
  c.Mode = 'Entity';
  c.Permissions = permissions;
  c.SaveStatus = null;
  c.Provider = { CreateTransactionGroup: vi.fn().mockResolvedValue(tg) };
  c.IsPermissionReallyDirty = () => true;
  c.cdr = { markForCheck: vi.fn() };
  c.PendingCountChanged = { emit: vi.fn() };
  c.GetRoleName = (id: string) => (id === 'r-sales' ? 'Sales' : 'Support');
  return { c, tg };
}

describe('EntityPermissionsGridComponent.SavePermissions', () => {
  it('reports a client-side refusal and never submits a partial group', async () => {
    const { c, tg } = makeGrid([permission('r-sales', true), permission('r-support', false, 'Permission denied')], true);

    expect(await c.SavePermissions()).toBe(false);
    expect(tg.Submit).not.toHaveBeenCalled();
    expect(c.SaveStatus?.Success).toBe(false);
    expect(c.SaveStatus?.Message).toMatch(/Support: Permission denied/);
  });

  it("reports the server's reason when Submit is refused", async () => {
    const { c } = makeGrid([permission('r-sales', true, 'Only an Owner may change this.')], false);

    expect(await c.SavePermissions()).toBe(false);
    expect(c.SaveStatus?.Message).toMatch(/Nothing was saved/);
    expect(c.SaveStatus?.Message).toMatch(/Sales: Only an Owner may change this\./);
  });

  it('confirms a save the server accepted', async () => {
    const { c, tg } = makeGrid([permission('r-sales', true), permission('r-support', true)], true);

    expect(await c.SavePermissions()).toBe(true);
    expect(tg.Submit).toHaveBeenCalledOnce();
    expect(c.SaveStatus).toEqual({ Success: true, Message: 'Saved 2 permissions.' });
  });
});

describe('EntityPermissionsGridComponent when read-only', () => {
  it('ignores a click on a permission and leaves it unchanged', () => {
    const c = Object.create(EntityPermissionsGridComponent.prototype) as SaveHost & {
      ReadOnly: boolean;
      flipPermission(event: { preventDefault(): void } | undefined, p: { CanRead: boolean }, type: 'Read', flip: boolean): void;
    };
    c.ReadOnly = true;
    const permission = { CanRead: false };
    const event = { preventDefault: vi.fn() };
    c.flipPermission(event, permission, 'Read', true);
    expect(permission.CanRead).toBe(false);
    expect(event.preventDefault).toHaveBeenCalled();
  });

  it('ignores a click on a role name (flip the whole row) and on a column header (flip the column)', () => {
    const permission = { CanRead: false, CanCreate: false, CanUpdate: false, CanDelete: false };
    const c = Object.create(EntityPermissionsGridComponent.prototype) as SaveHost & {
      ReadOnly: boolean;
      FlipRow(p: typeof permission): void;
      FlipAllPermissions(type: 'Read'): void;
    };
    c.ReadOnly = true;
    c.Permissions = [permission as unknown as FakePermission];

    c.FlipRow(permission);
    c.FlipAllPermissions('Read');

    expect(permission).toEqual({ CanRead: false, CanCreate: false, CanUpdate: false, CanDelete: false });
  });
});
