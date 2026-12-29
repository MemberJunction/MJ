import { describe, it, expect, vi } from 'vitest';
import { UserInfo } from '@memberjunction/core';
import type jwt from 'jsonwebtoken';

vi.mock('../config.js', () => ({
  userEmailMap: {},
  apiKey: 'test-api-key',
  mj_core_schema: '__mj',
  configInfo: {},
}));
vi.mock('../auth/index.js', () => ({
  GetSigningKeys: vi.fn(),
  GetSystemUser: vi.fn(),
  GetValidationOptions: vi.fn(),
  VerifyUserRecord: vi.fn(),
  ExtractUserInfoFromPayload: vi.fn(),
}));
vi.mock('../util.js', () => ({
  GetReadOnlyDataSource: vi.fn(),
  GetReadWriteDataSource: vi.fn(),
}));

import { BuildMagicLinkSessionUser } from '../context.js';
import { MAGIC_LINK_PROVIDER_NAME } from '../auth/magicLink/MagicLinkRouter.js';

const MAGIC_LINK_ISSUER = 'https://api.example.com';

const uuid = (a: string, b: string) =>
  [a.repeat(8), b.repeat(4), '4' + b.repeat(3), '8' + b.repeat(3), b.repeat(12)].join('-');
const ANON_USER_ID = uuid('A', '0');
const NAMED_USER_ID = uuid('B', '1');

function makeUserRecord(id: string, email: string): UserInfo {
  return new UserInfo(null, {
    ID: id,
    Name: 'Session Test User',
    Email: email,
    IsActive: true,
    Type: 'User',
    UserRoles: [],
  });
}

describe('BuildMagicLinkSessionUser', () => {
  it('sets AnonymousVisitorID from mj_sid for an anonymous magic-link token', () => {
    const baseUser = makeUserRecord(ANON_USER_ID, 'anonymous@magic-link.local');
    const payload: jwt.JwtPayload = {
      iss: MAGIC_LINK_ISSUER,
      mj_magic_link: true,
      mj_anon: true,
      mj_sid: 'sid-visitor-123',
      mj_scopes: [{ inviteId: 'inv-1', appId: 'app-1', role: 'Widget Guest', resourceId: 'res-shared' }],
    };

    const result = BuildMagicLinkSessionUser(baseUser, payload, MAGIC_LINK_PROVIDER_NAME, MAGIC_LINK_ISSUER);

    expect(result).not.toBe(baseUser);
    expect(result.IsMagicLinkAnonymous).toBe(true);
    expect(result.AnonymousVisitorID).toBe('sid-visitor-123');
    expect(result.MagicLinkScope?.ResourceID).toBe('res-shared');
    expect(baseUser.AnonymousVisitorID).toBeUndefined();
  });

  it('rejects an anonymous magic-link token without mj_sid', () => {
    const baseUser = makeUserRecord(ANON_USER_ID, 'anonymous@magic-link.local');
    const missingSid: jwt.JwtPayload = {
      iss: MAGIC_LINK_ISSUER,
      mj_magic_link: true,
      mj_anon: true,
      mj_scopes: [{ inviteId: 'inv-1', appId: 'app-1', role: 'Widget Guest', resourceId: 'res-shared' }],
    };
    const blankSid: jwt.JwtPayload = {
      iss: MAGIC_LINK_ISSUER,
      mj_magic_link: true,
      mj_anon: true,
      mj_sid: '   ',
    };

    expect(() => BuildMagicLinkSessionUser(baseUser, missingSid, MAGIC_LINK_PROVIDER_NAME, MAGIC_LINK_ISSUER)).toThrow(/mj_sid/);
    expect(() => BuildMagicLinkSessionUser(baseUser, blankSid, MAGIC_LINK_PROVIDER_NAME, MAGIC_LINK_ISSUER)).toThrow(/mj_sid/);
  });

  it('leaves AnonymousVisitorID undefined for a named magic-link token (with or without resource scope)', () => {
    const baseUser = makeUserRecord(NAMED_USER_ID, 'named@example.com');
    const unscopedNamed: jwt.JwtPayload = {
      iss: MAGIC_LINK_ISSUER,
      mj_magic_link: true,
      mj_scopes: [{ inviteId: 'inv-named', appId: 'app-1', role: 'UI' }],
    };
    const scopedNamed: jwt.JwtPayload = {
      iss: MAGIC_LINK_ISSUER,
      mj_magic_link: true,
      mj_scopes: [{ inviteId: 'inv-named-2', appId: 'app-1', role: 'UI', resourceId: 'res-named-1', resourceType: 'Report' }],
    };

    const unscopedResult = BuildMagicLinkSessionUser(baseUser, unscopedNamed, MAGIC_LINK_PROVIDER_NAME, MAGIC_LINK_ISSUER);
    expect(unscopedResult.AnonymousVisitorID).toBeUndefined();

    const scopedResult = BuildMagicLinkSessionUser(baseUser, scopedNamed, MAGIC_LINK_PROVIDER_NAME, MAGIC_LINK_ISSUER);
    expect(scopedResult.IsMagicLinkAnonymous).toBe(false);
    expect(scopedResult.MagicLinkScope?.ResourceID).toBe('res-named-1');
    expect(scopedResult.AnonymousVisitorID).toBeUndefined();
  });

  it('SEC-25: refuses forged mj_magic_link / mj_anon / mj_role / mj_scopes claims from non-magic-link providers or mismatched issuers', () => {
    const baseUser = makeUserRecord(ANON_USER_ID, 'attacker@federated.example');
    const forgedFromAuth0: jwt.JwtPayload = {
      iss: 'https://tenant.auth0.com/',
      mj_magic_link: true,
      mj_anon: true,
      mj_sid: 'forged-sid',
      mj_role: 'Developer',
      mj_scopes: [{ inviteId: 'forged', appId: 'app-1', role: 'Developer' }],
    };

    expect(() => BuildMagicLinkSessionUser(baseUser, forgedFromAuth0, 'auth0', MAGIC_LINK_ISSUER)).toThrow(/magic-link provider/i);
    expect(() => BuildMagicLinkSessionUser(baseUser, forgedFromAuth0, MAGIC_LINK_PROVIDER_NAME, MAGIC_LINK_ISSUER)).toThrow(/magic-link provider/i);
    expect(() => BuildMagicLinkSessionUser(baseUser, { iss: 'https://tenant.auth0.com/', mj_role: 'Developer' }, 'auth0', MAGIC_LINK_ISSUER)).toThrow(/magic-link provider/i);
  });
});
