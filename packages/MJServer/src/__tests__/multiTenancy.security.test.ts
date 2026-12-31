/**
 * Security edge-case tests for multi-tenancy hooks.
 *
 * Tests SQL injection attempts in tenant IDs, boundary conditions,
 * and scoping strategy edge cases that go beyond the happy-path tests
 * in multiTenancy.test.ts.
 */
import 'reflect-metadata';
import type { PubSubEngine } from 'type-graphql';
import { SQLServerDataProvider } from '@memberjunction/sqlserver-dataprovider';
import { ResolverBase } from '../generic/ResolverBase.js';
import { describe, it, expect, vi } from 'vitest';
import {
  CreateTenantPreRunViewHook,
  CreateTenantPreSaveHook,
  CreateTenantPreDeleteHook,
  CreateTenantMiddleware,
  IsValidTenantId,
  AttachTenantContext,
} from '../multiTenancy/index.js';
import type { Request, Response } from 'express';
import type { MultiTenancyConfig } from '../config.js';
import { EntityField, EntityFieldInfo, EntityInfo, Metadata, RunView, WellKnownUserSource, type BaseEntity, type RunViewParams, type UserInfo, type TenantContext } from '@memberjunction/core';

// Mock @memberjunction/core Metadata for entity schema lookup.
vi.mock('@memberjunction/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@memberjunction/core')>();

  class MockMetadata {
    Entities = [
      { Name: 'Customers', SchemaName: 'dbo' },
      { Name: 'Orders', SchemaName: 'dbo' },
      { Name: 'Users', SchemaName: '__mj' },
    ];

    // The hook validates that the tenant column resolves to a real, stored
    // (non-virtual) field before interpolating it as an identifier.
    EntityByName(name: string) {
      const entity = this.Entities.find(
        e => e.Name.trim().toLowerCase() === name.trim().toLowerCase()
      );
      if (!entity) return undefined;
      return {
        ...entity,
        Fields: [
          { Name: 'OrganizationID', IsVirtual: false },
          { Name: 'TenantID', IsVirtual: false },
          // A view-only column: must be REJECTED as a tenant column target
          { Name: 'OrganizationName', IsVirtual: true },
        ],
      };
    }

    // QuoteFilterIdentifier reads the STATIC Metadata.Provider, matching a real
    // server (Metadata.Provider is a DatabaseProviderBase instance). Tests that need
    // to exercise the no-provider-available fail-closed path override this locally.
    static Provider = {
      EntityByName: (name: string) => new MockMetadata().EntityByName(name),
      QuoteIdentifier: (name: string) => `[${name}]`,
    };
  }

  return {
    ...actual,
    Metadata: MockMetadata,
  };
});

function makeConfig(overrides: Partial<MultiTenancyConfig> = {}): MultiTenancyConfig {
  return {
    enabled: true,
    contextSource: 'header',
    tenantHeader: 'x-tenant-id',
    scopingStrategy: 'denylist',
    scopedEntities: [],
    autoExcludeCoreEntities: true,
    defaultTenantColumn: 'OrganizationID',
    entityColumnMappings: {},
    adminRoles: ['Admin'],
    writeProtection: 'strict',
    ...overrides,
  };
}

type MockUser = Parameters<ReturnType<typeof CreateTenantPreRunViewHook>>[1];

function makeUser(tenantId?: string, roles: string[] = []): MockUser {
  return {
    ID: 'user-1',
    TenantContext: tenantId ? { TenantID: tenantId, Source: 'header' as const } : undefined,
    UserRoles: roles.map(r => ({ Role: r, RoleID: `role-${r}`, UserID: 'user-1' })),
  } as MockUser;
}

// ─── SQL Injection in Tenant IDs ────────────────────────────────────────────

describe('Multi-Tenancy Security Edge Cases', () => {
  describe('SQL injection in tenant ID', () => {
    it.each(["' OR 1=1 --", "' UNION SELECT * FROM Users --", "abc'; DROP TABLE Customers; --"])(
      'rejects invalid context before constructing a filter (%s)', tenant => {
        const hook = CreateTenantPreRunViewHook(makeConfig());
        const params = { EntityName: 'Customers', ExtraFilter: '' } as RunViewParams;
        expect(() => hook(params, makeUser(tenant))).toThrow(/tenant context/);
        expect(params.ExtraFilter).toBe('');
      }
    );
  });

  // ─── Boundary validation: IsValidTenantId ───────────────────────────────

  describe('IsValidTenantId', () => {
    it('rejects a quote-based SQL injection payload', () => {
      expect(IsValidTenantId("x' OR '1'='1")).toBe(false);
    });

    it('rejects the empty string', () => {
      expect(IsValidTenantId('')).toBe(false);
    });

    it('rejects a 129-character string (max is 128)', () => {
      expect(IsValidTenantId('a'.repeat(129))).toBe(false);
    });

    it('accepts a 128-character string (boundary)', () => {
      expect(IsValidTenantId('a'.repeat(128))).toBe(true);
    });

    it('rejects whitespace, semicolons, and comparison operators', () => {
      expect(IsValidTenantId('tenant 1')).toBe(false);
      expect(IsValidTenantId('a;b')).toBe(false);
      expect(IsValidTenantId("1'='1")).toBe(false);
      expect(IsValidTenantId('a=b')).toBe(false);
    });

    it('accepts a standard GUID', () => {
      expect(IsValidTenantId('550e8400-e29b-41d4-a716-446655440000')).toBe(true);
    });

    it('accepts conservative identifiers with underscore, dot, and hyphen', () => {
      expect(IsValidTenantId('tenant_1.a-b')).toBe(true);
    });

    it('KNOWN GAP: accepts consecutive hyphens (SQL line-comment token) because GUIDs need hyphens', () => {
      // 'a--b' passes the character allowlist. This is safe today only because
      // every consumer interpolates the value inside a quote-escaped string
      // literal, where '--' is inert. If a future consumer places the tenant id
      // outside a quoted literal, this becomes a comment-injection vector —
      // flagged here so a tightening of the pattern flips this assertion.
      expect(IsValidTenantId('a--b')).toBe(true);
    });
  });

  // ─── attachTenantContext validation ─────────────────────────────────────

  describe('attachTenantContext', () => {
    function makePlainUser(): UserInfo {
      return { ID: 'user-1' } as unknown as UserInfo;
    }

    it('throws on an invalid tenant id instead of attaching it', () => {
      const user = makePlainUser();
      expect(() => AttachTenantContext(user, "x' OR '1'='1", 'header')).toThrow(/Invalid tenant identifier/);
      expect(user.TenantContext).toBeUndefined();
    });

    it('throws on empty and oversized tenant ids', () => {
      const user = makePlainUser();
      expect(() => AttachTenantContext(user, '', 'custom')).toThrow(/Invalid tenant identifier/);
      expect(() => AttachTenantContext(user, 'a'.repeat(129), 'custom')).toThrow(/Invalid tenant identifier/);
    });

    it('attaches a valid tenant id with the given source', () => {
      const user = makePlainUser();
      AttachTenantContext(user, 'tenant_1.a-b', 'linkedEntity');
      expect(user.TenantContext).toEqual<TenantContext>({ TenantID: 'tenant_1.a-b', Source: 'linkedEntity' });
    });
  });

  // ─── Tenant column resolution (identifier position) ─────────────────────

  describe('tenant column must resolve to a stored field', () => {
    it('produces a tenant predicate with a quoted identifier for a valid setup', () => {
      const hook = CreateTenantPreRunViewHook(makeConfig());
      const params = { EntityName: 'Customers', ExtraFilter: '' } as RunViewParams;
      const user = makeUser('t-1');

      const result = hook(params, user) as RunViewParams;
      expect(result.ExtraFilter).toBe("[OrganizationID] = 't-1'");
    });

    it('throws when the configured tenant column does not exist on the entity', () => {
      const hook = CreateTenantPreRunViewHook(makeConfig({ defaultTenantColumn: 'NoSuchColumn' }));
      const params = { EntityName: 'Customers', ExtraFilter: '' } as RunViewParams;
      const user = makeUser('tenant-1');

      expect(() => hook(params, user)).toThrow(/does not resolve to a stored field/);
    });

    it('throws when the tenant column resolves only to a VIRTUAL field', () => {
      const hook = CreateTenantPreRunViewHook(makeConfig({ defaultTenantColumn: 'OrganizationName' }));
      const params = { EntityName: 'Customers', ExtraFilter: '' } as RunViewParams;
      const user = makeUser('tenant-1');

      expect(() => hook(params, user)).toThrow(/does not resolve to a stored field/);
    });

    it('throws when an entityColumnMappings override points at a nonexistent column', () => {
      const hook = CreateTenantPreRunViewHook(makeConfig({
        entityColumnMappings: { 'Customers': "Bad]Column" },
      }));
      const params = { EntityName: 'Customers', ExtraFilter: '' } as RunViewParams;
      const user = makeUser('tenant-1');

      expect(() => hook(params, user)).toThrow(/does not resolve to a stored field/);
    });

    it('throws (fails closed) rather than falling back to hardcoded bracket quoting when no provider is available', () => {
      const savedProvider = Metadata.Provider;
      Metadata.Provider = undefined;
      try {
        const hook = CreateTenantPreRunViewHook(makeConfig());
        const params = { EntityName: 'Customers', ExtraFilter: '' } as RunViewParams;
        const user = makeUser('tenant-1');

        // A silent bracket-quoting fallback would produce invalid SQL on PostgreSQL
        // without ever surfacing an error — refusing to build the query at all is the
        // correct fail-closed behavior for a security-relevant identifier quote.
        expect(() => hook(params, user)).toThrow(/no database provider available/i);
      } finally {
        Metadata.Provider = savedProvider;
      }
    });
  });

  // ─── Tenant ID boundary values ──────────────────────────────────────────

  describe('Tenant ID boundary values', () => {
    it.each(['', 'a'.repeat(129), 'tenant<script>alert(1)</script>'])('refuses invalid identifiers (%s)', id => {
      const hook = CreateTenantPreRunViewHook(makeConfig());
      const params = { EntityName: 'Customers', ExtraFilter: '' } as RunViewParams;
      expect(() => hook(params, makeUser(id))).toThrow(/tenant context/);
    });

    it('should handle UUID tenant ID (standard format)', () => {
      const uuid = '550e8400-e29b-41d4-a716-446655440000';
      const hook = CreateTenantPreRunViewHook(makeConfig());
      const params = { EntityName: 'Customers', ExtraFilter: '' } as RunViewParams;
      const user = makeUser(uuid);

      const result = hook(params, user) as RunViewParams;
      expect(result.ExtraFilter).toBe(`[OrganizationID] = '${uuid}'`);
    });

    it('rejects a context from a different source', () => {
      const hook = CreateTenantPreRunViewHook(makeConfig({ contextSource: 'custom' }));
      expect(() => hook({ EntityName: 'Customers' } as RunViewParams, makeUser('t1'))).toThrow(/tenant context/);
    });
  });

  // ─── Admin role matching edge cases ────────────────────────────────────

  describe('Admin role matching', () => {
    it('should be case-insensitive for admin role matching', () => {
      const hook = CreateTenantPreRunViewHook(makeConfig({ adminRoles: ['Admin'] }));
      const params = { EntityName: 'Customers', ExtraFilter: '' } as RunViewParams;

      // User role is 'admin' (lowercase), config has 'Admin'
      const user = makeUser('tenant-1', ['admin']);
      const result = hook(params, user) as RunViewParams;
      expect(result.ExtraFilter).toBe(''); // bypassed
    });

    it('should handle whitespace in role names', () => {
      const hook = CreateTenantPreRunViewHook(makeConfig({ adminRoles: [' Admin '] }));
      const params = { EntityName: 'Customers', ExtraFilter: '' } as RunViewParams;

      const user = makeUser('tenant-1', ['Admin']);
      const result = hook(params, user) as RunViewParams;
      expect(result.ExtraFilter).toBe(''); // bypassed due to trim
    });

    it('should not bypass for non-admin roles', () => {
      const hook = CreateTenantPreRunViewHook(makeConfig({ adminRoles: ['Admin'] }));
      const params = { EntityName: 'Customers', ExtraFilter: '' } as RunViewParams;

      const user = makeUser('tenant-1', ['User', 'Editor']);
      const result = hook(params, user) as RunViewParams;
      expect(result.ExtraFilter).toContain('OrganizationID');
    });

    it('should handle user with empty roles array', () => {
      const hook = CreateTenantPreRunViewHook(makeConfig());
      const params = { EntityName: 'Customers', ExtraFilter: '' } as RunViewParams;

      const user = makeUser('tenant-1', []);
      const result = hook(params, user) as RunViewParams;
      expect(result.ExtraFilter).toContain('OrganizationID'); // not an admin
    });
  });

  // ─── Entity name matching edge cases ──────────────────────────────────

  describe('Entity name matching', () => {
    it('should be case-insensitive for entity names in allowlist', () => {
      const hook = CreateTenantPreRunViewHook(makeConfig({
        scopingStrategy: 'allowlist',
        scopedEntities: ['customers'],
      }));
      const params = { EntityName: 'Customers', ExtraFilter: '' } as RunViewParams;
      const user = makeUser('tenant-1');

      const result = hook(params, user) as RunViewParams;
      expect(result.ExtraFilter).toContain('OrganizationID');
    });

    it('should handle whitespace in entity names', () => {
      const hook = CreateTenantPreRunViewHook(makeConfig({
        scopingStrategy: 'allowlist',
        scopedEntities: [' Customers '],
      }));
      const params = { EntityName: 'Customers', ExtraFilter: '' } as RunViewParams;
      const user = makeUser('tenant-1');

      const result = hook(params, user) as RunViewParams;
      expect(result.ExtraFilter).toContain('OrganizationID');
    });

    it('requires an entity or a resolvable view', () => {
      const hook = CreateTenantPreRunViewHook(makeConfig());
      expect(() => hook({}, makeUser('tenant-1'))).toThrow(/Entity name/);
    });

    it.each([{ ViewID: '550e8400-e29b-41d4-a716-446655440000' }, { ViewName: 'Orders' }])(
      'resolves a saved view with the request provider and caller (%#)', async params => {
        const hook = CreateTenantPreRunViewHook(makeConfig());
        const user = makeUser('tenant-1');
        const provider: typeof Metadata.Provider = Object.create(Metadata.Provider);
        const lookup = vi.spyOn(RunView, 'GetEntityNameFromRunViewParams')
          .mockResolvedValueOnce('Orders').mockResolvedValueOnce('Missing');
        try {
          const result = await hook({ ...params }, user, provider);
          expect(result.ExtraFilter).toBe("[OrganizationID] = 'tenant-1'");
          expect(lookup).toHaveBeenCalledWith(expect.objectContaining(params), provider, user);
          await expect(hook(params, user, provider)).rejects.toThrow(/resolve/);
        } finally {
          lookup.mockRestore();
        }
      });
  });

  // ─── Tenant middleware edge cases ─────────────────────────────────────

  describe('createTenantMiddleware', () => {
    it('should skip tenant resolution when no userPayload on request', () => {
      const middleware = CreateTenantMiddleware(makeConfig());
      const req = { headers: { 'x-tenant-id': 'tenant-1' } } as unknown as Parameters<typeof middleware>[0];
      const res = {} as Parameters<typeof middleware>[1];
      const next = vi.fn();

      middleware(req, res, next);

      expect(next).toHaveBeenCalledTimes(1);
    });

    it('should attach TenantContext to a CLONED userRecord when userPayload and header are present', () => {
      const middleware = CreateTenantMiddleware(makeConfig());
      const userRecord = { ID: 'u1' } as Record<string, unknown>;
      const userPayload = { userRecord, email: 'test@test.com', sessionId: 's1' };
      const req = {
        headers: { 'x-tenant-id': 'tenant-abc' },
        userPayload,
      } as unknown as Parameters<typeof middleware>[0];
      const res = {} as Parameters<typeof middleware>[1];
      const next = vi.fn();

      middleware(req, res, next);

      expect(next).toHaveBeenCalledTimes(1);
      // Clone-before-stamp: the SHARED cached record must never be mutated —
      // stamping it in place leaks one session's tenant to concurrent sessions.
      expect(userRecord['TenantContext']).toBeUndefined();
      const stamped = userPayload.userRecord as unknown as UserInfo;
      expect(stamped).not.toBe(userRecord);
      expect(stamped.ID).toBe('u1');
      expect(stamped.TenantContext).toEqual({
        TenantID: 'tenant-abc',
        Source: 'header',
      });
    });

    it('should reject an invalid tenant header with 400 and never attach or continue', () => {
      const middleware = CreateTenantMiddleware(makeConfig());
      const userRecord = { ID: 'u1' } as Record<string, unknown>;
      const userPayload = { userRecord, email: 'test@test.com', sessionId: 's1' };
      const req = {
        headers: { 'x-tenant-id': "x' OR '1'='1" },
        userPayload,
      } as unknown as Parameters<typeof middleware>[0];
      const json = vi.fn();
      const status = vi.fn().mockReturnValue({ json });
      const res = { status } as unknown as Parameters<typeof middleware>[1];
      const next = vi.fn();

      middleware(req, res, next);

      // Reject the REQUEST — never degrade to an unscoped (fail-open) session
      expect(status).toHaveBeenCalledWith(400);
      expect(json).toHaveBeenCalledWith({ error: 'Invalid tenant identifier' });
      expect(next).not.toHaveBeenCalled();
      expect(userPayload.userRecord).toBe(userRecord);
      expect(userRecord['TenantContext']).toBeUndefined();
    });

    it('should handle case-insensitive header name', () => {
      const middleware = CreateTenantMiddleware(makeConfig({ tenantHeader: 'X-Tenant-ID' }));
      const userRecord = { ID: 'u1' } as Record<string, unknown>;
      const userPayload = { userRecord, email: 'test@test.com', sessionId: 's1' };
      const req = {
        // Express normalizes headers to lowercase
        headers: { 'x-tenant-id': 'tenant-xyz' },
        userPayload,
      } as unknown as Parameters<typeof middleware>[0];
      const res = {} as Parameters<typeof middleware>[1];
      const next = vi.fn();

      middleware(req, res, next);

      expect((userPayload.userRecord as unknown as UserInfo).TenantContext).toEqual({
        TenantID: 'tenant-xyz',
        Source: 'header',
      });
    });

    it('should reject a request with no tenant header with 400 rather than run it unscoped', () => {
      const middleware = CreateTenantMiddleware(makeConfig());
      const userRecord = { ID: 'u1', UserRoles: [{ Role: 'Member' }] } as Record<string, unknown>;
      const req = {
        headers: {},
        userPayload: { userRecord, email: 'test@test.com', sessionId: 's1' },
      } as unknown as Parameters<typeof middleware>[0];
      const json = vi.fn();
      const status = vi.fn().mockReturnValue({ json });
      const res = { status } as unknown as Parameters<typeof middleware>[1];
      const next = vi.fn();

      middleware(req, res, next);

      expect(status).toHaveBeenCalledWith(400);
      expect(json).toHaveBeenCalledWith({ error: expect.stringContaining('Missing x-tenant-id header') });
      expect(next).not.toHaveBeenCalled();
      expect(userRecord['TenantContext']).toBeUndefined();
    });

    it('should treat an empty tenant header as missing', () => {
      const middleware = CreateTenantMiddleware(makeConfig());
      const req = {
        headers: { 'x-tenant-id': '' },
        userPayload: { userRecord: { ID: 'u1' }, email: 'test@test.com', sessionId: 's1' },
      } as unknown as Parameters<typeof middleware>[0];
      const status = vi.fn().mockReturnValue({ json: vi.fn() });
      const res = { status } as unknown as Parameters<typeof middleware>[1];
      const next = vi.fn();

      middleware(req, res, next);

      expect(status).toHaveBeenCalledWith(400);
      expect(next).not.toHaveBeenCalled();
    });

    it('requires a header for administrators even when the payload claims system status', () => {
      const middleware = CreateTenantMiddleware(makeConfig());
      const req: Partial<Request> = {
        headers: {},
        userPayload: { userRecord: makeUser(undefined, ['Admin']), isSystemUser: true, email: 'admin@example.test', sessionId: 's1' },
      };
      const status = vi.fn().mockReturnValue({ json: vi.fn() });
      const next = vi.fn();
      const res: Partial<Response> = { status };
      middleware(req as Request, res as Response, next);
      expect(status).toHaveBeenCalledWith(400);
      expect(next).not.toHaveBeenCalled();
    });

    it('recognizes the service identity without a tenant across middleware and hooks', () => {
      const config = makeConfig();
      const middleware = CreateTenantMiddleware(config);
      const user = makeUser();
      const req: Partial<Request> = { headers: {}, userPayload: { userRecord: user, email: 'system@example.test', sessionId: 's1' } };
      const next = vi.fn();
      const source = vi.spyOn(WellKnownUserSource.Instance, 'IsSystemUser').mockImplementation(candidate => candidate === user);
      try {
        middleware(req as Request, {} as Response, next);
        expect(next).toHaveBeenCalledOnce();
        const params = { EntityName: 'Customers' } as RunViewParams;
        expect(CreateTenantPreRunViewHook(config)(params, user)).toBe(params);
        expect(CreateTenantPreSaveHook(config)({} as Parameters<ReturnType<typeof CreateTenantPreSaveHook>>[0], user)).toBe(true);
      } finally {
        source.mockRestore();
      }
    });

    it('binds the stamped user to REST and GraphQL for this request only', () => {
      const middleware = CreateTenantMiddleware(makeConfig());
      const sharedUser = makeUser();
      const request = {
        headers: { 'x-tenant-id': 'tenant-rest' },
        userPayload: { userRecord: sharedUser, email: 'test@test.com', sessionId: 's1' },
        mjUser: sharedUser,
      };
      const next = vi.fn(() => {
        expect(request.mjUser).toBe(request.userPayload.userRecord);
        expect(request.mjUser.TenantContext?.TenantID).toBe('tenant-rest');
      });
      const req: Partial<Request> = request;
      middleware(req as Request, {} as Response, next);
      expect(next).toHaveBeenCalledOnce();
      expect(sharedUser.TenantContext).toBeUndefined();
    });

    it('should reject a repeated header (array value) with 400 rather than guessing which value applies', () => {
      const middleware = CreateTenantMiddleware(makeConfig());
      const userRecord = { ID: 'u1' } as Record<string, unknown>;
      const userPayload = { userRecord, email: 'test@test.com', sessionId: 's1' };
      const req = {
        // Express delivers a repeated header as string[]
        headers: { 'x-tenant-id': ['tenant-A', 'tenant-B'] },
        userPayload,
      } as unknown as Parameters<typeof middleware>[0];
      const json = vi.fn();
      const status = vi.fn().mockReturnValue({ json });
      const res = { status } as unknown as Parameters<typeof middleware>[1];
      const next = vi.fn();

      middleware(req, res, next);

      expect(status).toHaveBeenCalledWith(400);
      expect(next).not.toHaveBeenCalled();
      expect(userPayload.userRecord).toBe(userRecord);
      expect(userRecord['TenantContext']).toBeUndefined();
    });

    it('two concurrent requests for the same shared user with different headers do not cross-contaminate', () => {
      const middleware = CreateTenantMiddleware(makeConfig());
      const sharedUserRecord = { ID: 'u1', UserRoles: [] } as unknown as Record<string, unknown>;

      const reqA = {
        headers: { 'x-tenant-id': 'tenant-A' },
        userPayload: { userRecord: sharedUserRecord, email: 'a@test.com', sessionId: 'sA' },
      } as unknown as Parameters<typeof middleware>[0];
      const reqB = {
        headers: { 'x-tenant-id': 'tenant-B' },
        userPayload: { userRecord: sharedUserRecord, email: 'b@test.com', sessionId: 'sB' },
      } as unknown as Parameters<typeof middleware>[0];
      const res = { status: vi.fn().mockReturnThis(), json: vi.fn() } as unknown as Parameters<typeof middleware>[1];

      middleware(reqA, res, vi.fn());
      middleware(reqB, res, vi.fn());

      const userA = (reqA as unknown as { userPayload: { userRecord: UserInfo } }).userPayload.userRecord;
      const userB = (reqB as unknown as { userPayload: { userRecord: UserInfo } }).userPayload.userRecord;
      expect(userA.TenantContext?.TenantID).toBe('tenant-A');
      expect(userB.TenantContext?.TenantID).toBe('tenant-B');
      expect((sharedUserRecord as unknown as UserInfo).TenantContext).toBeUndefined();
    });
  });

  // ─── Client ExtraFilter containment ───────────────────────────────────

  describe('client ExtraFilter must stay inside its parentheses', () => {
    // The hook builds `(<ExtraFilter>) AND (<tenant>)`. A filter that closes a parenthesis it did
    // not open turns that into `(1=1) OR (1=1) AND (<tenant>)`: AND binds tighter than OR, so the
    // tenant predicate would narrow only one side of an OR the caller controls.
    const escapes = [
      '1=1) OR (1=1',
      "Name = 'a') OR (Name = 'b'",
      '1=1)) OR ((1=1',
    ];

    it.each(escapes)('refuses the ExtraFilter %j instead of ANDing the tenant predicate onto it', (extraFilter) => {
      const hook = CreateTenantPreRunViewHook(makeConfig());
      const params = { EntityName: 'Customers', ExtraFilter: extraFilter } as RunViewParams;

      expect(() => hook(params, makeUser('tenant-abc'))).toThrow(/parenthesis/);
    });

    it('refuses an ExtraFilter that ends inside an unterminated string literal', () => {
      const hook = CreateTenantPreRunViewHook(makeConfig());
      const params = { EntityName: 'Customers', ExtraFilter: "Name = 'a" } as RunViewParams;

      expect(() => hook(params, makeUser('tenant-abc'))).toThrow(/unterminated/);
    });

    it('refuses an ExtraFilter that contains a comment', () => {
      const hook = CreateTenantPreRunViewHook(makeConfig());
      const params = { EntityName: 'Customers', ExtraFilter: "Name = 'a' -- note\n" } as RunViewParams;

      expect(() => hook(params, makeUser('tenant-abc'))).toThrow(/comment/);
    });

    it('applies the PostgreSQL rules too when the provider dialect is unknown', () => {
      // The mocked Metadata.Provider here is not a database provider, so the hook reads the filter
      // with every supported dialect.
      const hook = CreateTenantPreRunViewHook(makeConfig());
      const params = { EntityName: 'Customers', ExtraFilter: 'Name = $$x$$' } as RunViewParams;

      expect(() => hook(params, makeUser('tenant-abc'))).toThrow(/dollar/);
    });

    it('keeps a balanced ExtraFilter and the tenant predicate as separate parenthesized terms', () => {
      const hook = CreateTenantPreRunViewHook(makeConfig());
      const params = { EntityName: 'Customers', ExtraFilter: "Name = 'a) OR (b' OR Name = 'c'" } as RunViewParams;

      const result = hook(params, makeUser('tenant-abc')) as RunViewParams;
      expect(result.ExtraFilter).toBe("(Name = 'a) OR (b' OR Name = 'c') AND ([OrganizationID] = 'tenant-abc')");
    });
  });

  // ─── PreSave security edge cases ──────────────────────────────────────

  describe('PreSave security', () => {
    function makeEntity(entityName: string, tenantValue: string | null, isSaved: boolean) {
      const field = new EntityField(new EntityFieldInfo({ Name: 'OrganizationID', Type: 'nvarchar', AllowsNull: true, AllowUpdateAPI: true, IsVirtual: false }), tenantValue);
      field.ResetOldValue();
      const entity: Partial<BaseEntity> = {
        EntityInfo: new EntityInfo({ Name: entityName, SchemaName: entityName === 'AI Models' ? '__mj' : 'dbo' }),
        IsSaved: isSaved,
        GetFieldByName: column => column === 'OrganizationID' ? field : null,
      };
      return entity as BaseEntity;
    }

    it('requires stored truth and rejects a forged tenant baseline without change tracking', async () => {
      const user = makeUser('tenant-a');
      const input = { ID: 'row', OrganizationID: 'tenant-a', OldValues___: [{ Key: 'ID', Value: 'row' }, { Key: 'OrganizationID', Value: 'tenant-a' }] };
      const info = new EntityInfo({
        Name: 'Customers', SchemaName: 'dbo', TrackRecordChanges: false,
        EntityFields: [{ Name: 'ID', Type: 'nvarchar', IsPrimaryKey: true }, { Name: 'OrganizationID', Type: 'nvarchar' }],
      });
      const provider = new SQLServerDataProvider();
      class Probe extends ResolverBase {
        protected override ListenForEntityMessages() {}
        public Update() {
          return this.UpdateRecord(info.Name, input, provider, {
            userRecord: user, sessionId: 'test', email: 'user@example.org',
          }, {} as PubSubEngine);
        }
        public MustLoad() {
          return this.MustLoadTruthFromDatabase(info, input, false, false, user);
        }
      }
      const probe = new Probe();
      const config = makeConfig();
      const req: Partial<Request> = {
        headers: { 'x-tenant-id': 'tenant-a' },
        userPayload: { userRecord: user, sessionId: 'test', email: 'user@example.org' },
      };
      const off = vi.fn(() => probe.MustLoad());
      CreateTenantMiddleware(makeConfig({ writeProtection: 'off' }))(req as Request, {} as Response, off);
      expect(off).toHaveReturnedWith(false);
      const update = vi.fn(async () => {
        expect(probe.MustLoad()).toBe(true);
        const stored = makeEntity(info.Name, 'tenant-b', true);
        const load = vi.fn(async () => true);
        const hook = CreateTenantPreSaveHook(config);
        const record: Partial<BaseEntity> = {
          ...stored, EntityInfo: info, InnerLoad: load,
          GetAll: () => ({ ID: 'row', OrganizationID: 'tenant-b' }),
          SetMany: () => { stored.GetFieldByName('OrganizationID')!.Value = input.OrganizationID; },
          Save: async () => {
            const result = hook(stored, user);
            if (typeof result === 'string') throw new Error(result);
            return true;
          },
        };
        vi.spyOn(provider, 'GetEntityObject').mockResolvedValue(record as BaseEntity);
        await expect(probe.Update()).rejects.toThrow('Save rejected');
        expect(load).toHaveBeenCalledOnce();
      });
      CreateTenantMiddleware(config)(req as Request, {} as Response, update);
      expect(update).toHaveBeenCalledOnce();
      await update.mock.results[0].value;
    });

    it('checks the stored tenant on delete even when the submitted field matches the caller', () => {
      const hook = CreateTenantPreDeleteHook(makeConfig());
      const entity = makeEntity('Customers', 'tenant-b', true);
      entity.GetFieldByName('OrganizationID')!.Value = 'tenant-a';
      expect(hook(entity, makeUser('tenant-a'))).toBe(false);
      expect(hook(entity, makeUser('tenant-b'))).toBe(true);
    });

    it('rejects tenantless deletes before applying write exemptions', () => {
      const hook = CreateTenantPreDeleteHook(makeConfig());
      const system = vi.spyOn(WellKnownUserSource.Instance, 'IsSystemUser').mockReturnValue(false);
      try {
        expect(hook(makeEntity('Customers', 'tenant-a', true), makeUser())).toBe(false);
      } finally {
        system.mockRestore();
      }
    });

    it('warns on cross-tenant deletes in log mode and preserves administrative access', () => {
      const hook = CreateTenantPreDeleteHook(makeConfig({ writeProtection: 'log' }));
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      try {
        const entity = makeEntity('Customers', 'tenant-b', true);
        expect(hook(entity, makeUser('tenant-a'))).toBe(true);
        expect(hook(entity, makeUser('tenant-a', ['Admin']))).toBe(true);
        expect(warn).toHaveBeenCalledOnce();
      } finally {
        warn.mockRestore();
      }
    });

    it('should reject save with SQL injection in entity tenant column', () => {
      const hook = CreateTenantPreSaveHook(makeConfig());
      const entity = makeEntity('Customers', "' OR 1=1 --", true);
      const user = makeUser('tenant-abc');

      const result = hook(entity, user);
      expect(typeof result).toBe('string');
      expect(result).toContain('Save rejected');
    });

    it('validates both the original tenant and the submitted value', () => {
      const hook = CreateTenantPreSaveHook(makeConfig());
      const entity = makeEntity('Customers', 'tenant-other', true);
      const field = entity.GetFieldByName('OrganizationID')!;
      field.Value = 'tenant-abc';
      expect(hook(entity, makeUser('tenant-abc'))).toContain('Save rejected');
      field.Value = null;
      expect(hook(entity, makeUser('tenant-other'))).toContain('Save rejected');
    });

    it('matches UUID casing while preserving case for other tenant keys', () => {
      const hook = CreateTenantPreSaveHook(makeConfig());
      const uuid = '550e8400-e29b-41d4-a716-446655440000';
      expect(hook(makeEntity('Customers', uuid, true), makeUser(uuid.toUpperCase()))).toBe(true);
      expect(hook(makeEntity('Customers', 'abc', true), makeUser('ABC'))).toContain('Save rejected');
    });

    it('rejects missing tenant fields', () => {
      const hook = CreateTenantPreSaveHook(makeConfig({ defaultTenantColumn: 'missing' }));
      expect(hook(makeEntity('Customers', null, false), makeUser('tenant-abc'))).toContain('stored field');
    });

    it('requires context even before administrative and write protection exemptions', () => {
      const entity = makeEntity('Customers', 'tenant-abc', true);
      const hook = CreateTenantPreSaveHook(makeConfig());
      expect(hook(entity, undefined)).toContain('tenant context');
      expect(hook(entity, makeUser(undefined, ['Admin']))).toContain('tenant context');
      expect(hook(entity, makeUser('invalid tenant', ['Admin']))).toContain('tenant context');
      expect(CreateTenantPreSaveHook(makeConfig({ writeProtection: 'off' }))(entity, makeUser())).toContain('tenant context');
      expect(CreateTenantPreSaveHook(makeConfig({ enabled: false }))(entity, undefined)).toBe(true);
    });

    it('allows non-tenant reads and writes of unscoped shared core entities while still refusing tenant-scoped entities', () => {
      const config = makeConfig();
      const readHook = CreateTenantPreRunViewHook(config);
      const coreParams = { EntityName: 'Users', ExtraFilter: '' } as RunViewParams;
      expect(readHook(coreParams, makeUser())).toBe(coreParams);

      const scopedParams = { EntityName: 'Customers', ExtraFilter: '' } as RunViewParams;
      expect(() => readHook(scopedParams, makeUser())).toThrow(/tenant context/);

      const saveHook = CreateTenantPreSaveHook(config);
      const deleteHook = CreateTenantPreDeleteHook(config);
      const coreEntity = makeEntity('AI Models', null, true);
      const scopedEntity = makeEntity('Customers', 'tenant-abc', true);

      expect(saveHook(coreEntity, makeUser())).toBe(true);
      expect(deleteHook(coreEntity, makeUser())).toBe(true);
      expect(saveHook(scopedEntity, makeUser())).toContain('tenant context');
      expect(deleteHook(scopedEntity, makeUser())).toBe(false);
    });

    it('refuses saved views whose resolved entity does not match the supplied EntityName hint', async () => {
      const config = makeConfig();
      const readHook = CreateTenantPreRunViewHook(config);
      const getNameSpy = vi.spyOn(RunView, 'GetEntityNameFromRunViewParams').mockResolvedValue('Customers');
      try {
        const mismatched = { ViewID: 'view-1', EntityName: 'Users', ExtraFilter: '' } as RunViewParams;
        await expect(Promise.resolve(readHook(mismatched, makeUser()))).rejects.toThrow(/tenant context/);
        await expect(Promise.resolve(readHook(mismatched, makeUser('tenant-abc')))).rejects.toThrow(/Unable to resolve the view entity/);
      } finally {
        getNameSpy.mockRestore();
      }
    });
  });
});
