/**
 * ResolveOAuthUser maps the identity in a validated bearer token to the MemberJunction user an MCP
 * request runs as. It must never resolve to the built-in System or Anonymous principal, or to an
 * inactive account. `@memberjunction/server` is mocked for the user lookup only, because importing
 * it for real loads the server config, which needs database settings.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ANONYMOUS_USER_EMAIL, ANONYMOUS_USER_ID, SYSTEM_USER_EMAIL, SYSTEM_USER_ID } from '@memberjunction/core';

const { mockVerifyUserRecord } = vi.hoisted(() => ({ mockVerifyUserRecord: vi.fn() }));

// The module loader reads every auth helper once; only the user lookup is used here.
vi.mock('@memberjunction/server', () => ({
  verifyUserRecord: mockVerifyUserRecord,
  getSigningKeys: vi.fn(),
  extractUserInfoFromPayload: vi.fn(),
  ScreenTokenEmailClaims: vi.fn(),
  IssuerRequiresVerifiedEmail: vi.fn(),
  EvaluateServerExternalEmailVerification: vi.fn(),
}));

import { ResolveOAuthUser } from '../auth/TokenValidator.js';

describe('ResolveOAuthUser built-in principals', () => {
  beforeEach(() => {
    mockVerifyUserRecord.mockReset();
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
  });

  it('resolves an active ordinary user', async () => {
    mockVerifyUserRecord.mockResolvedValue({ ID: 'user-1', Email: 'person@corp.example', IsActive: true });
    const result = await ResolveOAuthUser({ email: 'person@corp.example' });
    expect(result.error).toBeUndefined();
    expect(result.user?.ID).toBe('user-1');
  });

  it.each([SYSTEM_USER_EMAIL, ANONYMOUS_USER_EMAIL])(
    'refuses the built-in address %s before looking up or creating a user',
    async (email) => {
      mockVerifyUserRecord.mockResolvedValue({ ID: 'user-1', Email: email, IsActive: true });
      const result = await ResolveOAuthUser({ email });
      expect(result.user).toBeUndefined();
      expect(result.error?.code).toBe('invalid_token');
      expect(mockVerifyUserRecord).not.toHaveBeenCalled();
    },
  );

  it.each([SYSTEM_USER_ID, ANONYMOUS_USER_ID])(
    'refuses an address that resolves to the built-in user record %s',
    async (id) => {
      mockVerifyUserRecord.mockResolvedValue({ ID: id, Email: 'service@corp.example', IsActive: true });
      const result = await ResolveOAuthUser({ email: 'service@corp.example' });
      expect(result.user).toBeUndefined();
      expect(result.error?.code).toBe('invalid_token');
    },
  );

  it('refuses an inactive user', async () => {
    mockVerifyUserRecord.mockResolvedValue({ ID: 'user-2', Email: 'former@corp.example', IsActive: false });
    const result = await ResolveOAuthUser({ email: 'former@corp.example' });
    expect(result.user).toBeUndefined();
    expect(result.error?.code).toBe('user_inactive');
  });
});
