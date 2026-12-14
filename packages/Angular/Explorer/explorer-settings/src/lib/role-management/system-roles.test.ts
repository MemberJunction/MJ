import { describe, it, expect } from 'vitest';
import { IsSystemRoleName, SYSTEM_ROLE_NAMES } from './system-roles';

describe('IsSystemRoleName', () => {
  it('recognizes the three roles every MemberJunction database ships with', () => {
    expect([...SYSTEM_ROLE_NAMES].sort()).toEqual(['Developer', 'Integration', 'UI']);
    for (const name of SYSTEM_ROLE_NAMES) {
      expect(IsSystemRoleName(name)).toBe(true);
    }
  });

  it('ignores case and surrounding whitespace, as the server does', () => {
    expect(IsSystemRoleName('ui')).toBe(true);
    expect(IsSystemRoleName(' INTEGRATION ')).toBe(true);
  });

  it('treats every other name as a custom role', () => {
    // The names the screen used to hard-code. None of them is a role MemberJunction ships.
    for (const name of ['Administrator', 'User', 'Guest', 'Sales Manager', 'UI Admin']) {
      expect(IsSystemRoleName(name)).toBe(false);
    }
  });

  it('treats a missing name as a custom role', () => {
    expect(IsSystemRoleName(null)).toBe(false);
    expect(IsSystemRoleName(undefined)).toBe(false);
    expect(IsSystemRoleName('')).toBe(false);
  });
});
