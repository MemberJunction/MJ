// type-graphql decorators on the resolver class call Reflect.getMetadata, which only
// exists when this polyfill is loaded first (mirrors RealtimeBridgeResolver.test.ts).
import 'reflect-metadata';

import { describe, it, expect, vi } from 'vitest';

// This test exercises only the plain, exported token-lifecycle functions at the
// bottom of GetDataResolver.ts — NOT the `GetData`/`GetAllEntities` resolver
// methods. Those methods (and the module-level `import ... from '../index.js'`)
// pull in MJServer's entire bootstrap graph (SQL Server provider, Apollo server,
// env-driven config validation), which is both heavy and requires live DB env
// vars to even import. Mock those heavy imports out so this file stays a true,
// isolated unit test of the token-tracking logic (mirrors the mocking convention
// in RealtimeBridgeResolver.test.ts).
vi.mock('../../index.js', () => ({ GetDbType: vi.fn(),
    get getDbType() { return this.GetDbType; } }));
vi.mock('@memberjunction/generic-database-provider', () => ({
  QueryCompositionEngine: vi.fn(function (this: { HasCompositionTokens: () => boolean }) {
    this.HasCompositionTokens = vi.fn(() => false);
  }),
}));
vi.mock('../../util.js', () => ({ GetReadOnlyDataSource: vi.fn(), GetReadOnlyProvider: vi.fn() }));
const mockSystemUser = {
  ID: 'ecafccac-69b1-48ed-9c12-b570f4f5c762',
  Name: 'System',
  Email: 'system@memberjunction.org',
};
vi.mock('../../auth/index.js', () => ({ GetSystemUser: vi.fn(async () => mockSystemUser),
    get getSystemUser() { return this.GetSystemUser; } }));
vi.mock('@memberjunction/sqlserver-dataprovider', () => ({
  SQLServerDataProvider: {
    ExecuteSQLWithPool: vi.fn(),
  },
}));

import {
  GetDataResolver,
  GetDataInputType,
  RegisterAccessToken,
  DeleteAccessToken,
  TokenExists,
  IsTokenValid,
  RecordTokenUse,
  PruneExpiredTokens,
  GetAccessTokenCount,
  MAX_TOKEN_USES_PER_TOKEN,
  GetTokenUsesForTest,
} from '../GetDataResolver.js';
import { GetReadOnlyDataSource } from '../../util.js';
import { SQLServerDataProvider } from '@memberjunction/sqlserver-dataprovider';
import type { AppContext } from '../../types.js';

// ---------------------------------------------------------------------------
// Regression coverage for a memory leak (Memory Leak Audit Round 7, Critical):
// `__accessTokens` (module-level array backing GetDataResolver's short-lived
// access tokens) grew forever — nothing ever removed an expired token,
// `deleteAccessToken()` has no production caller, and `isTokenValid()` only
// checked expiry without pruning. `registerAccessToken()` now sweeps expired
// tokens (via `pruneExpiredTokens()`) on every call, so the array self-bounds to
// roughly "tokens registered within one lifespan window" instead of growing with
// total lifetime registrations.
//
// Each test uses a unique token (uuidv4-backed default, or an explicit unique
// string) so state from other tests sharing the same module-level array doesn't
// interfere with assertions.
// ---------------------------------------------------------------------------

let seq = 0;
const uniqueToken = () => `test-token-${Date.now()}-${++seq}`;

describe('GetDataResolver access-token lifecycle', () => {
  it('registerAccessToken() creates a token that is valid and exists', () => {
    const token = uniqueToken();
    const created = RegisterAccessToken(token, 60_000);
    expect(created.Token).toBe(token);
    expect(TokenExists(token)).toBe(true);
    expect(IsTokenValid(token)).toBe(true);
  });

  it('registerAccessToken() throws when the same custom token is registered twice', () => {
    const token = uniqueToken();
    RegisterAccessToken(token, 60_000);
    expect(() => RegisterAccessToken(token, 60_000)).toThrow(/already exists/);
  });

  it('isTokenValid() is false for an unknown token and for an expired one', () => {
    expect(IsTokenValid('never-registered-token')).toBe(false);

    const token = uniqueToken();
    RegisterAccessToken(token, -1); // already expired (ExpiresAt in the past)
    expect(IsTokenValid(token)).toBe(false);
  });

  it('deleteAccessToken() removes a token and throws for an unknown one', () => {
    const token = uniqueToken();
    RegisterAccessToken(token, 60_000);
    expect(TokenExists(token)).toBe(true);

    DeleteAccessToken(token);
    expect(TokenExists(token)).toBe(false);
    expect(() => DeleteAccessToken(token)).toThrow(/does not exist/);
  });

  it('recordTokenUse() appends to TokenUses and throws for an unknown token', () => {
    const token = uniqueToken();
    RegisterAccessToken(token, 60_000);

    expect(() => RecordTokenUse(token, { some: 'payload' })).not.toThrow();
    expect(() => RecordTokenUse('never-registered-token', {})).toThrow(/does not exist/);
  });

  it('pruneExpiredTokens() removes only tokens whose ExpiresAt has passed', () => {
    const expiredToken = uniqueToken();
    const liveToken = uniqueToken();
    RegisterAccessToken(expiredToken, -1); // already expired
    RegisterAccessToken(liveToken, 60_000); // still valid

    PruneExpiredTokens();

    expect(TokenExists(expiredToken)).toBe(false);
    expect(TokenExists(liveToken)).toBe(true);
  });

  it('pruneExpiredTokens() accepts an injected "now" for deterministic testing', () => {
    const token = uniqueToken();
    const registeredAt = new Date('2026-01-01T00:00:00Z');
    RegisterAccessToken(token, 5 * 60 * 1000); // 5-minute lifespan from real "now"

    // Simulate a check far in the future — token should count as expired at that instant.
    const farFuture = new Date(registeredAt.getTime() + 365 * 24 * 60 * 60 * 1000);
    PruneExpiredTokens(farFuture);

    expect(TokenExists(token)).toBe(false);
  });

  it('the core Round 7 regression: registering many expired tokens does not grow the array without bound', () => {
    const before = GetAccessTokenCount();

    // Simulate 50 short-lived tokens that all expire immediately (e.g. a burst
    // of external calls with a near-zero lifespan, or tokens whose consumer
    // never came back before expiry — the exact shape of the leak this fix
    // addresses).
    for (let i = 0; i < 50; i++) {
      RegisterAccessToken(`${uniqueToken()}-burst-${i}`, -1);
    }

    // Register one more, healthy token — its registerAccessToken() call sweeps
    // all 50 expired ones out, so the count should NOT have grown by 51; it
    // should only reflect whatever was live before plus this one new token.
    const survivorToken = uniqueToken();
    RegisterAccessToken(survivorToken, 60_000);

    // The 50 expired burst tokens must be gone — the array self-bounded rather
    // than accumulating every registration for the life of the process.
    expect(GetAccessTokenCount()).toBeLessThan(before + 51);
    expect(TokenExists(survivorToken)).toBe(true);
  });

  it('never leaks raw secret token values in thrown or returned error messages', async () => {
    const duplicateSecret = `secret-dup-${uniqueToken()}`;
    RegisterAccessToken(duplicateSecret, 60_000);

    try {
      RegisterAccessToken(duplicateSecret, 60_000);
      expect.unreachable('Expected duplicate registration to throw');
    } catch (err) {
      expect((err as Error).message).not.toContain(duplicateSecret);
    }

    const missingSecret = `secret-missing-${uniqueToken()}`;
    try {
      DeleteAccessToken(missingSecret);
      expect.unreachable('Expected deleting unknown token to throw');
    } catch (err) {
      expect((err as Error).message).not.toContain(missingSecret);
    }

    try {
      RecordTokenUse(missingSecret, {});
      expect.unreachable('Expected recording unknown token use to throw');
    } catch (err) {
      expect((err as Error).message).not.toContain(missingSecret);
    }

    const resolver = new GetDataResolver();
    const input = new GetDataInputType();
    input.Token = missingSecret;
    input.Queries = ['SELECT 1'];
    const output = await resolver.GetData(input, { dataSources: [] } as Partial<AppContext> as AppContext);
    expect(output.Success).toBe(false);
    expect(JSON.stringify(output.ErrorMessages)).not.toContain(missingSecret);
  });

  it('rejects empty tokens and near-miss prefix tokens across multiple active slots', () => {
    const first = `slot-a-${uniqueToken()}`;
    const second = `slot-b-${uniqueToken()}`;
    RegisterAccessToken(first, 60_000);
    RegisterAccessToken(second, 60_000);

    expect(IsTokenValid('')).toBe(false);
    expect(TokenExists('')).toBe(false);
    expect(IsTokenValid(first.slice(0, -1))).toBe(false);
    expect(IsTokenValid(`${second}-extra`)).toBe(false);
    expect(IsTokenValid(first)).toBe(true);
    expect(IsTokenValid(second)).toBe(true);
  });

  it('GetData records only lightweight summary stats in TokenUses and does not retain multi-MB result rows', async () => {
    const token = uniqueToken();
    RegisterAccessToken(token, 60_000);

    const fakeDataSource = {};
    const mockGetReadOnlyDataSource = vi.mocked(GetReadOnlyDataSource);
    mockGetReadOnlyDataSource.mockReturnValue(fakeDataSource as never);

    const mockExec = vi.mocked(SQLServerDataProvider.ExecuteSQLWithPool);
    mockExec.mockResolvedValue([{ ID: '1', Payload: 'x'.repeat(100_000) }]);

    const resolver = new GetDataResolver();
    const input = new GetDataInputType();
    input.Token = token;
    input.Queries = ['SELECT ID, Payload FROM SomeTable'];

    const output = await resolver.GetData(input, { dataSources: [fakeDataSource] } as Partial<AppContext> as AppContext);
    expect(output.Success).toBe(true);
    expect(output.Results).toHaveLength(1);
    expect(mockExec).toHaveBeenCalledWith(fakeDataSource, 'SELECT ID, Payload FROM SomeTable', undefined, mockSystemUser);

    const uses = GetTokenUsesForTest(token);
    expect(uses).toBeDefined();
    expect(uses).toHaveLength(1);

    const recordedPayload = uses![0].UsePayload;
    expect(recordedPayload).toEqual({
      QueryCount: 1,
      Success: true,
      ErrorCount: 0,
    });
    // Explicitly verify results and queries data are NOT retained in the payload
    expect(recordedPayload).not.toHaveProperty('request');
    expect(recordedPayload).not.toHaveProperty('results');
    expect(JSON.stringify(recordedPayload)).not.toContain('Payload');
    expect(JSON.stringify(recordedPayload)).not.toContain('x'.repeat(1000));
  });

  it('RecordTokenUse caps TokenUses length to MAX_TOKEN_USES_PER_TOKEN (100) to prevent unbounded memory growth', () => {
    expect(MAX_TOKEN_USES_PER_TOKEN).toBe(100);

    const token = uniqueToken();
    RegisterAccessToken(token, 60_000);

    for (let i = 0; i < 150; i++) {
      RecordTokenUse(token, { useIndex: i });
    }

    const uses = GetTokenUsesForTest(token);
    expect(uses).toBeDefined();
    expect(uses).toHaveLength(MAX_TOKEN_USES_PER_TOKEN);

    // Oldest 50 entries were shifted out, so uses[0] is index 50, and last is index 149
    expect(uses![0].UsePayload).toEqual({ useIndex: 50 });
    expect(uses![MAX_TOKEN_USES_PER_TOKEN - 1].UsePayload).toEqual({ useIndex: 149 });
  });
});
