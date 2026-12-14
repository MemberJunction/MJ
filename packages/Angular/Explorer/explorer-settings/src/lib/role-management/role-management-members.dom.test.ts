/**
 * The Roles screen shows how many users hold each role, and refuses to delete one that is still
 * held: the database's foreign key would refuse it anyway, after a confirmation that promised the
 * delete would "affect all users assigned to this role".
 */
import { describe, it, expect, vi } from 'vitest';
import { RoleManagementComponent } from './role-management.component';

interface MembersHost {
  memberCounts: Map<string, number>;
  SelectedRole: { ID: string; Name: string } | null;
  Provider: unknown;
  GetMemberCount(role: { ID: string }): number;
  DeleteRole(): Promise<void>;
}

function makeComponent(counts: Record<string, number>) {
  const c = Object.create(RoleManagementComponent.prototype) as MembersHost;
  c.memberCounts = new Map(Object.entries(counts));
  c.Provider = { GetEntityObject: vi.fn() };
  return c;
}

describe('RoleManagementComponent role members', () => {
  it('counts members by role ID, whatever its case', () => {
    const c = makeComponent({ 'a0b1c2d3-0000-4000-8000-000000000001': 4 });
    expect(c.GetMemberCount({ ID: 'A0B1C2D3-0000-4000-8000-000000000001' })).toBe(4);
    expect(c.GetMemberCount({ ID: 'ffffffff-0000-4000-8000-000000000009' })).toBe(0);
  });

  it('labels the roles MemberJunction ships as System and everything else as Custom', () => {
    const c = Object.create(RoleManagementComponent.prototype) as RoleManagementComponent;
    const label = (Name: string) => c.GetRoleTypeLabel({ Name } as Parameters<RoleManagementComponent['GetRoleTypeLabel']>[0]);
    const shipped = ['Developer', 'Integration', 'UI', 'System', 'Widget Guest', 'Magic Link Baseline', 'Feedback Reviewer', 'Support & Compliance'];
    expect(shipped.map(label)).toEqual(shipped.map(() => 'System'));
    expect(['Administrator', 'User', 'Guest', 'Sales Manager'].map(label)).toEqual(['Custom', 'Custom', 'Custom', 'Custom']);
  });

  it('does not attempt to delete a role that users still hold', async () => {
    const c = makeComponent({ 'role-held': 2 });
    c.SelectedRole = { ID: 'ROLE-HELD', Name: 'Sales' };
    await c.DeleteRole();
    expect((c.Provider as { GetEntityObject: ReturnType<typeof vi.fn> }).GetEntityObject).not.toHaveBeenCalled();
  });
});
