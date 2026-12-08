/**
 * CloneUserForSessionContext must carry every per-session context (a lossy clone silently drops a
 * restriction, which fails open), and stamping the clone must never write through to the source,
 * which is often the shared UserCache instance.
 */
import { describe, it, expect } from 'vitest';
import { UserInfo } from '@memberjunction/core';
import { CloneUserForSessionContext } from '../auth/sessionUserClone.js';

const USER_ID = 'U0000000-0000-0000-0000-000000000001';

function buildSourceUser(): UserInfo {
  const user = new UserInfo(null, {
    ID: USER_ID,
    Name: 'Test User',
    Email: 'test@example.com',
    IsActive: true,
    Type: 'User',
    UserRoles: [{ UserID: USER_ID, RoleID: 'R0000000-0000-0000-0000-000000000001', Role: 'Developer' }],
  });
  user.TenantContext = { TenantID: 'tenant-1', Source: 'header' };
  user.MagicLinkScope = { ResourceID: 'res-1', ResourceType: 'Reports' } as UserInfo['MagicLinkScope'];
  user.IsMagicLinkAnonymous = true;
  user.AnonymousVisitorID = 'visitor-sid-1';
  return user;
}

describe('CloneUserForSessionContext', () => {
  it('carries identity, roles and every per-session context', () => {
    const source = buildSourceUser();
    const clone = CloneUserForSessionContext(source);
    expect(clone).not.toBe(source);
    expect(clone.ID).toBe(USER_ID);
    expect(clone.Email).toBe('test@example.com');
    expect(clone.UserRoles.map(r => r.Role)).toEqual(['Developer']);
    expect(clone.TenantContext).toEqual({ TenantID: 'tenant-1', Source: 'header' });
    expect(clone.MagicLinkScope).toEqual(source.MagicLinkScope);
    expect(clone.IsMagicLinkAnonymous).toBe(true);
    expect(clone.AnonymousVisitorID).toBe('visitor-sid-1');
  });

  it('stamping the clone leaves the source untouched', () => {
    const source = buildSourceUser();
    const clone = CloneUserForSessionContext(source);
    clone.TenantContext = { TenantID: 'tenant-2', Source: 'header' };
    expect(source.TenantContext?.TenantID).toBe('tenant-1');
  });
});
