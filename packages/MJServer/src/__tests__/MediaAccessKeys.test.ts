import { describe, it, expect } from 'vitest';
import { createHmac } from 'node:crypto';
import jwt from 'jsonwebtoken';
import { UserInfo } from '@memberjunction/core';
import { GetGlobalObjectStore } from '@memberjunction/global';
import {
  ComputeMediaSessionContextKey,
  ExtractMediaAccessSessionContext,
  MediaAccessKeyManager,
  MEDIA_ACCESS_TOKEN_TYPE,
} from '../rest/MediaAccessKeys.js';

/**
 * The manager is a process-wide BaseSingleton whose secret is resolved lazily on first
 * Sign/Verify. Tests share that single ephemeral secret (no MJ_BASE_ENCRYPTION_KEY in the
 * test env), which is exactly what production does within one process.
 */
describe('MediaAccessKeyManager', () => {
  it('signs a token that round-trips through Verify with the correct claims', () => {
    const km = MediaAccessKeyManager.Instance;
    const { Token, ExpiresAt } = km.Sign('FILE-1', 'USER-1');

    expect(typeof Token).toBe('string');
    expect(ExpiresAt.getTime()).toBeGreaterThan(Date.now());

    const result = km.Verify(Token);
    expect(result.Valid).toBe(true);
    if (result.Valid) {
      expect(result.Claims.fileId).toBe('FILE-1');
      expect(result.Claims.userId).toBe('USER-1');
      expect(result.Claims.typ).toBe(MEDIA_ACCESS_TOKEN_TYPE);
    }
  });

  it('honors the requested TTL on ExpiresAt', () => {
    const km = MediaAccessKeyManager.Instance;
    const { ExpiresAt } = km.Sign('FILE-2', 'USER-2', 2); // 2 hours
    const deltaMs = ExpiresAt.getTime() - Date.now();
    // ~2h, allow a generous window for execution time.
    expect(deltaMs).toBeGreaterThan(1.9 * 3600 * 1000);
    expect(deltaMs).toBeLessThan(2.1 * 3600 * 1000);
  });

  it('rejects a tampered token', () => {
    const km = MediaAccessKeyManager.Instance;
    const { Token } = km.Sign('FILE-3', 'USER-3');
    const tampered = Token.slice(0, -2) + (Token.slice(-2) === 'AA' ? 'BB' : 'AA');
    expect(km.Verify(tampered).Valid).toBe(false);
  });

  it('rejects a malformed / empty token', () => {
    const km = MediaAccessKeyManager.Instance;
    expect(km.Verify('').Valid).toBe(false);
    expect(km.Verify('not.a.jwt').Valid).toBe(false);
  });

  it('rejects an expired token', () => {
    const km = MediaAccessKeyManager.Instance;
    // Negative TTL → already expired when minted.
    const { Token } = km.Sign('FILE-4', 'USER-4', -1);
    expect(km.Verify(Token).Valid).toBe(false);
  });

  it('rejects a token with the wrong typ even when validly signed with the real secret', () => {
    const km = MediaAccessKeyManager.Instance;
    const uploadToken = km.SignUpload('USER-5').Token;
    expect(km.Verify(uploadToken).Valid).toBe(false);

    const mediaToken = km.Sign('FILE-5', 'USER-5').Token;
    expect(km.VerifyUpload(mediaToken).Valid).toBe(false);
  });

  it('derives a domain-separated HS256 signing key from MJ_BASE_ENCRYPTION_KEY and rejects tokens signed with the raw master key', () => {
    const store = GetGlobalObjectStore();
    const savedStoreSecret = store?.['___MEDIA_ACCESS_SECRET___'];
    const savedEnvKey = process.env.MJ_BASE_ENCRYPTION_KEY;
    const rawMasterKey = 'test-master-encryption-key-do-not-use-directly';

    try {
      if (store) {
        delete store['___MEDIA_ACCESS_SECRET___'];
      }
      process.env.MJ_BASE_ENCRYPTION_KEY = rawMasterKey;

      const isolatedKm = new MediaAccessKeyManager();
      const { Token } = isolatedKm.Sign('FILE-KEY-SEP', 'USER-KEY-SEP');

      // Round-trips through the manager using the derived subkey
      const verified = isolatedKm.Verify(Token);
      expect(verified.Valid).toBe(true);

      // Matches the documented HMAC-SHA256 key derivation label
      const expectedDerivedSecret = createHmac('sha256', rawMasterKey)
        .update('mj-media-access-token-signing-v1')
        .digest('base64');
      const decoded = jwt.verify(Token, expectedDerivedSecret, { algorithms: ['HS256'] });
      expect(typeof decoded).toBe('object');

      // A JWT signed directly with the raw MJ_BASE_ENCRYPTION_KEY MUST be rejected
      const forgedWithRawMasterKey = jwt.sign(
        { fileId: 'FILE-KEY-SEP', userId: 'USER-KEY-SEP', typ: MEDIA_ACCESS_TOKEN_TYPE },
        rawMasterKey,
        { algorithm: 'HS256', expiresIn: 3600 },
      );
      expect(isolatedKm.Verify(forgedWithRawMasterKey).Valid).toBe(false);
    } finally {
      if (savedEnvKey === undefined) {
        delete process.env.MJ_BASE_ENCRYPTION_KEY;
      } else {
        process.env.MJ_BASE_ENCRYPTION_KEY = savedEnvKey;
      }
      if (store) {
        if (savedStoreSecret === undefined) {
          delete store['___MEDIA_ACCESS_SECRET___'];
        } else {
          store['___MEDIA_ACCESS_SECRET___'] = savedStoreSecret;
        }
      }
    }
  });

  it('extracts SessionContext only for scoped or anonymous sessions and round-trips it cleanly through Sign/Verify', () => {
    const km = MediaAccessKeyManager.Instance;

    // Ordinary named user: no SessionContext emitted so live DB roles always govern re-checks
    const plainUser = new UserInfo(null, {
      ID: '11111111-1111-4111-8111-111111111111',
      Name: 'Claire Dubois',
      Email: 'claire.dubois@icf.example',
      IsActive: true,
      UserRoles: [{ UserID: '11111111-1111-4111-8111-111111111111', RoleID: '44444444-4444-4444-8444-444444444441', Role: 'UI' }],
    });
    expect(ExtractMediaAccessSessionContext(plainUser)).toBeUndefined();

    // Anonymous magic-link guest: preserves IsMagicLinkAnonymous, AnonymousVisitorID, SynthesizedRoles, and MagicLinkScope
    const anonGuest = new UserInfo(null, {
      ID: '273910DF-28F1-45C1-A8F8-6E9AD8E5F008',
      Name: 'Anonymous',
      Email: 'anonymous@icf.example',
      IsActive: true,
      UserRoles: [
        { UserID: '273910DF-28F1-45C1-A8F8-6E9AD8E5F008', RoleID: '44444444-4444-4444-8444-444444444442', Role: 'Guest Reader' },
        { UserID: '273910DF-28F1-45C1-A8F8-6E9AD8E5F008', RoleID: '44444444-4444-4444-8444-444444444441', Role: 'Media Viewer' },
      ],
    });
    anonGuest.IsMagicLinkAnonymous = true;
    anonGuest.AnonymousVisitorID = 'sid-guest-alpha';
    anonGuest.MagicLinkScope = { ResourceType: 'Artifact', ResourceID: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1' };

    const extracted = ExtractMediaAccessSessionContext(anonGuest);
    expect(extracted).toEqual({
      IsMagicLinkAnonymous: true,
      AnonymousVisitorID: 'sid-guest-alpha',
      SynthesizedRoles: [
        { RoleID: '44444444-4444-4444-8444-444444444441', Role: 'Media Viewer' },
        { RoleID: '44444444-4444-4444-8444-444444444442', Role: 'Guest Reader' },
      ],
      MagicLinkScope: { ResourceType: 'Artifact', ResourceID: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1' },
    });

    const { Token } = km.Sign('FILE-ANON', anonGuest.ID, 1, extracted);
    const verified = km.Verify(Token);
    expect(verified.Valid).toBe(true);
    if (verified.Valid) {
      expect(verified.Claims.SessionContext).toEqual(extracted);
    }

    // Named user with MagicLinkScope: captures MagicLinkScope but NEVER SynthesizedRoles
    const scopedNamed = new UserInfo(null, {
      ID: '11111111-1111-4111-8111-111111111111',
      Name: 'Claire Dubois',
      Email: 'claire.dubois@icf.example',
      IsActive: true,
      UserRoles: [{ UserID: '11111111-1111-4111-8111-111111111111', RoleID: '44444444-4444-4444-8444-444444444441', Role: 'UI' }],
    });
    scopedNamed.MagicLinkScope = { ResourceType: 'Artifact', ResourceID: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2' };
    const namedCtx = ExtractMediaAccessSessionContext(scopedNamed);
    expect(namedCtx).toEqual({
      MagicLinkScope: { ResourceType: 'Artifact', ResourceID: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2' },
    });
    expect(namedCtx?.SynthesizedRoles).toBeUndefined();
  });

  it('partitions session cache keys across guests sharing the same userId and rejects malformed SessionContext claims', () => {
    const keyGuestA = ComputeMediaSessionContextKey({
      IsMagicLinkAnonymous: true,
      AnonymousVisitorID: 'sid-guest-a',
      SynthesizedRoles: [{ RoleID: '44444444-4444-4444-8444-444444444441' }],
      MagicLinkScope: { ResourceType: 'Artifact', ResourceID: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1' },
    });
    const keyGuestB = ComputeMediaSessionContextKey({
      IsMagicLinkAnonymous: true,
      AnonymousVisitorID: 'sid-guest-b',
      SynthesizedRoles: [{ RoleID: '44444444-4444-4444-8444-444444444441' }],
      MagicLinkScope: { ResourceType: 'Artifact', ResourceID: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2' },
    });
    const keyGuestAUpper = ComputeMediaSessionContextKey({
      IsMagicLinkAnonymous: true,
      AnonymousVisitorID: 'SID-GUEST-A',
      SynthesizedRoles: [{ RoleID: '44444444-4444-4444-8444-444444444441'.toUpperCase() }],
      MagicLinkScope: { ResourceType: 'artifact', ResourceID: 'AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAA1' },
    });
    expect(keyGuestA).not.toBe(keyGuestB);
    expect(keyGuestA).toBe(keyGuestAUpper);
    expect(ComputeMediaSessionContextKey(undefined)).toBe('');

    const store = GetGlobalObjectStore();
    const secret = store?.['___MEDIA_ACCESS_SECRET___'] as string;
    const km = MediaAccessKeyManager.Instance;

    // SynthesizedRoles on a non-anonymous token must be rejected
    const badNamedRoles = jwt.sign(
      {
        fileId: 'FILE-BAD',
        userId: 'USER-1',
        typ: MEDIA_ACCESS_TOKEN_TYPE,
        SessionContext: { SynthesizedRoles: [{ RoleID: '44444444-4444-4444-8444-444444444441' }] },
      },
      secret,
      { algorithm: 'HS256', expiresIn: 3600 },
    );
    expect(km.Verify(badNamedRoles).Valid).toBe(false);

    // Unknown key in SessionContext must be rejected
    const badUnknownKey = jwt.sign(
      {
        fileId: 'FILE-BAD',
        userId: 'USER-1',
        typ: MEDIA_ACCESS_TOKEN_TYPE,
        SessionContext: { UnknownKey: true },
      },
      secret,
      { algorithm: 'HS256', expiresIn: 3600 },
    );
    expect(km.Verify(badUnknownKey).Valid).toBe(false);
  });
});
