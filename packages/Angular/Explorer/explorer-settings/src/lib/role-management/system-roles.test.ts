import { describe, it, expect } from 'vitest';
import { FEATURE_ROLE_NAMES, IsSystemRoleName, STANDARD_ROLE_NAMES, SYSTEM_ROLE_NAMES } from './system-roles';

describe('IsSystemRoleName', () => {
  it('recognizes the three roles every MemberJunction database starts with', () => {
    expect([...STANDARD_ROLE_NAMES].sort()).toEqual(['Developer', 'Integration', 'UI']);
    for (const name of STANDARD_ROLE_NAMES) {
      expect(IsSystemRoleName(name)).toBe(true);
    }
  });

  it('recognizes the five roles MemberJunction ships for a feature', () => {
    expect([...FEATURE_ROLE_NAMES].sort()).toEqual([
      'Feedback Reviewer',
      'Magic Link Baseline',
      'Support & Compliance',
      'System',
      'Widget Guest',
    ]);
    for (const name of FEATURE_ROLE_NAMES) {
      expect(IsSystemRoleName(name)).toBe(true);
    }
  });

  it('counts each shipped role once', () => {
    expect(SYSTEM_ROLE_NAMES).toHaveLength(8);
    expect(new Set(SYSTEM_ROLE_NAMES.map(name => name.toLowerCase())).size).toBe(8);
  });

  it('ignores case and surrounding whitespace, as the server does', () => {
    expect(IsSystemRoleName('ui')).toBe(true);
    expect(IsSystemRoleName(' INTEGRATION ')).toBe(true);
    expect(IsSystemRoleName('widget guest')).toBe(true);
    expect(IsSystemRoleName(' support & compliance ')).toBe(true);
  });

  it('treats every other name as a custom role', () => {
    // The first three are names the screen used to hard-code. The rest only resemble a shipped role.
    for (const name of ['Administrator', 'User', 'Guest', 'Sales Manager', 'UI Admin', 'System Admin', 'Widget Guests', 'Support']) {
      expect(IsSystemRoleName(name)).toBe(false);
    }
  });

  it('treats a missing name as a custom role', () => {
    expect(IsSystemRoleName(null)).toBe(false);
    expect(IsSystemRoleName(undefined)).toBe(false);
    expect(IsSystemRoleName('')).toBe(false);
  });
});
