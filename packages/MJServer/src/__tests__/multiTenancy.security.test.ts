/**
 * Security edge-case tests for multi-tenancy hooks.
 *
 * Tests SQL injection attempts in tenant IDs, boundary conditions,
 * and scoping strategy edge cases that go beyond the happy-path tests
 * in multiTenancy.test.ts.
 */
import { describe, it, expect, vi } from 'vitest';
import {
  createTenantPreRunViewHook,
  createTenantPreSaveHook,
  createTenantMiddleware,
  IsValidTenantId,
  attachTenantContext,
} from '../multiTenancy/index.js';
import type { MultiTenancyConfig } from '../config.js';
import { EntityField, EntityFieldInfo, EntityInfo, SetSystemUserLookup, type BaseEntity, type RunViewParams, type UserInfo, type TenantContext } from '@memberjunction/core';

// Mock @memberjunction/core Metadata for entity schema lookup.
vi.mock('@memberjunction/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@memberjunction/core')>();

  class MockMetadata {
    Entities = [
      { Name: 'Customers', SchemaName: 'dbo' },
      { Name: 'Orders', SchemaName: 'dbo' },
      { Name: 'Users', SchemaName: '__mj' },
    ];
    EntityByName(name: string) {
      const entity = this.Entities.find(e => e.Name.trim().toLowerCase() === name.trim().toLowerCase());
      if (!entity) return undefined;
      return {
        ...entity,
        Fields: [
          { Name: 'OrganizationID', IsVirtual: false },
          { Name: 'TenantID', IsVirtual: false },
          { Name: 'OrganizationName', IsVirtual: true },
        ],
      };
    }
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

type MockUser = Parameters<ReturnType<typeof createTenantPreRunViewHook>>[1];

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
        const hook = createTenantPreRunViewHook(makeConfig());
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
      expect(() => attachTenantContext(user, "x' OR '1'='1", 'header')).toThrow(/Invalid tenant identifier/);
      expect(user.TenantContext).toBeUndefined();
    });

    it('throws on empty and oversized tenant ids', () => {
      const user = makePlainUser();
      expect(() => attachTenantContext(user, '', 'custom')).toThrow(/Invalid tenant identifier/);
      expect(() => attachTenantContext(user, 'a'.repeat(129), 'custom')).toThrow(/Invalid tenant identifier/);
    });

    it('attaches a valid tenant id with the given source', () => {
      const user = makePlainUser();
      attachTenantContext(user, 'tenant_1.a-b', 'linkedEntity');
      expect(user.TenantContext).toEqual<TenantContext>({ TenantID: 'tenant_1.a-b', Source: 'linkedEntity' });
    });
  });


  // ─── Tenant ID boundary values ──────────────────────────────────────────

  describe('Tenant ID boundary values', () => {
    it.each(['', 'a'.repeat(129), 'tenant<script>alert(1)</script>'])('refuses invalid identifiers (%s)', (id) => {
      const hook = createTenantPreRunViewHook(makeConfig());
      const params = { EntityName: 'Customers', ExtraFilter: '' } as RunViewParams;
      expect(() => hook(params, makeUser(id))).toThrow(/tenant context/);
      expect(params.ExtraFilter).toBe('');
    });

    it('should handle UUID tenant ID (standard format)', () => {
      const uuid = '550e8400-e29b-41d4-a716-446655440000';
      const hook = createTenantPreRunViewHook(makeConfig());
      const params = { EntityName: 'Customers', ExtraFilter: '' } as RunViewParams;
      const user = makeUser(uuid);

      const result = hook(params, user) as RunViewParams;
      expect(result.ExtraFilter).toBe(`[OrganizationID] = '${uuid}'`);
    });
  });

  // ─── Admin role matching edge cases ────────────────────────────────────

  describe('Admin role matching', () => {
    it('should be case-insensitive for admin role matching', () => {
      const hook = createTenantPreRunViewHook(makeConfig({ adminRoles: ['Admin'] }));
      const params = { EntityName: 'Customers', ExtraFilter: '' } as RunViewParams;

      // User role is 'admin' (lowercase), config has 'Admin'
      const user = makeUser('tenant-1', ['admin']);
      const result = hook(params, user) as RunViewParams;
      expect(result.ExtraFilter).toBe(''); // bypassed
    });

    it('should handle whitespace in role names', () => {
      const hook = createTenantPreRunViewHook(makeConfig({ adminRoles: [' Admin '] }));
      const params = { EntityName: 'Customers', ExtraFilter: '' } as RunViewParams;

      const user = makeUser('tenant-1', ['Admin']);
      const result = hook(params, user) as RunViewParams;
      expect(result.ExtraFilter).toBe(''); // bypassed due to trim
    });

    it('should not bypass for non-admin roles', () => {
      const hook = createTenantPreRunViewHook(makeConfig({ adminRoles: ['Admin'] }));
      const params = { EntityName: 'Customers', ExtraFilter: '' } as RunViewParams;

      const user = makeUser('tenant-1', ['User', 'Editor']);
      const result = hook(params, user) as RunViewParams;
      expect(result.ExtraFilter).toContain('OrganizationID');
    });

    it('should handle user with empty roles array', () => {
      const hook = createTenantPreRunViewHook(makeConfig());
      const params = { EntityName: 'Customers', ExtraFilter: '' } as RunViewParams;

      const user = makeUser('tenant-1', []);
      const result = hook(params, user) as RunViewParams;
      expect(result.ExtraFilter).toContain('OrganizationID'); // not an admin
    });
  });

  // ─── Entity name matching edge cases ──────────────────────────────────

  describe('Entity name matching', () => {
    it('should be case-insensitive for entity names in allowlist', () => {
      const hook = createTenantPreRunViewHook(makeConfig({
        scopingStrategy: 'allowlist',
        scopedEntities: ['customers'],
      }));
      const params = { EntityName: 'Customers', ExtraFilter: '' } as RunViewParams;
      const user = makeUser('tenant-1');

      const result = hook(params, user) as RunViewParams;
      expect(result.ExtraFilter).toContain('OrganizationID');
    });

    it('should handle whitespace in entity names', () => {
      const hook = createTenantPreRunViewHook(makeConfig({
        scopingStrategy: 'allowlist',
        scopedEntities: [' Customers '],
      }));
      const params = { EntityName: 'Customers', ExtraFilter: '' } as RunViewParams;
      const user = makeUser('tenant-1');

      const result = hook(params, user) as RunViewParams;
      expect(result.ExtraFilter).toContain('OrganizationID');
    });

    it('fails closed when EntityName is missing from params', () => {
      const hook = createTenantPreRunViewHook(makeConfig());
      const params = { ExtraFilter: '' } as RunViewParams;
      expect(() => hook(params, makeUser('tenant-1'))).toThrow(/Entity name is required/);
    });
  });

  // ─── Tenant middleware edge cases ─────────────────────────────────────

  describe('createTenantMiddleware', () => {
    it('should skip tenant resolution when no userPayload on request', () => {
      const middleware = createTenantMiddleware(makeConfig());
      const req = { headers: { 'x-tenant-id': 'tenant-1' } } as unknown as Parameters<typeof middleware>[0];
      const res = {} as Parameters<typeof middleware>[1];
      const next = vi.fn();

      middleware(req, res, next);

      expect(next).toHaveBeenCalledTimes(1);
    });

    it('should attach TenantContext to a CLONED userRecord when userPayload and header are present', () => {
      const middleware = createTenantMiddleware(makeConfig());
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
      const middleware = createTenantMiddleware(makeConfig());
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
      const middleware = createTenantMiddleware(makeConfig({ tenantHeader: 'X-Tenant-ID' }));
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
      const middleware = createTenantMiddleware(makeConfig());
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

      // The hooks leave a user with no TenantContext unfiltered, so continuing would show every tenant's rows
      expect(status).toHaveBeenCalledWith(400);
      expect(json).toHaveBeenCalledWith({ error: expect.stringContaining('Missing x-tenant-id header') });
      expect(next).not.toHaveBeenCalled();
      expect(userRecord['TenantContext']).toBeUndefined();
    });

    it('should treat an empty tenant header as missing', () => {
      const middleware = createTenantMiddleware(makeConfig());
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

    it('rejects an admin-role user without a tenant header (only system user is exempt)', () => {
      const middleware = createTenantMiddleware(makeConfig({ adminRoles: ['Admin'] }));
      const userRecord = { ID: 'u1', UserRoles: [{ Role: ' admin ' }] } as Record<string, unknown>;
      const req = {
        headers: {},
        userPayload: { userRecord, email: 'admin@test.com', sessionId: 's1' },
      } as unknown as Parameters<typeof middleware>[0];
      const json = vi.fn();
      const status = vi.fn().mockReturnValue({ json });
      const res = { status, json } as unknown as Parameters<typeof middleware>[1];
      const next = vi.fn();

      middleware(req, res, next);

      expect(status).toHaveBeenCalledWith(400);
      expect(next).not.toHaveBeenCalled();
      expect(userRecord['TenantContext']).toBeUndefined();
    });

    it('should reject a repeated header (array value) with 400 rather than guessing which value applies', () => {
      const middleware = createTenantMiddleware(makeConfig());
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
      const middleware = createTenantMiddleware(makeConfig());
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

    it('should point req.mjUser (read by the REST routes) at the stamped copy as well', () => {
      const middleware = createTenantMiddleware(makeConfig());
      const sharedUserRecord = { ID: 'u1' } as Record<string, unknown>;
      const req = {
        headers: { 'x-tenant-id': 'tenant-rest' },
        userPayload: { userRecord: sharedUserRecord, email: 'test@test.com', sessionId: 's1' },
        mjUser: sharedUserRecord,
      } as unknown as Parameters<typeof middleware>[0];
      const res = {} as Parameters<typeof middleware>[1];
      const next = vi.fn();

      middleware(req, res, next);

      const record = req as unknown as { mjUser: UserInfo; userPayload: { userRecord: UserInfo } };
      expect(next).toHaveBeenCalledTimes(1);
      expect(record.mjUser).toBe(record.userPayload.userRecord);
      expect(record.mjUser.TenantContext?.TenantID).toBe('tenant-rest');
      expect((sharedUserRecord as unknown as UserInfo).TenantContext).toBeUndefined();
    });

    it('should let the system user through without a tenant header', () => {
      const middleware = createTenantMiddleware(makeConfig());
      const req = {
        headers: {},
        userPayload: { userRecord: { ID: 'sys' }, email: 'system@test.com', sessionId: 's1', isSystemUser: true },
      } as unknown as Parameters<typeof middleware>[0];
      const status = vi.fn();
      const res = { status } as unknown as Parameters<typeof middleware>[1];
      const next = vi.fn();

      middleware(req, res, next);

      expect(next).toHaveBeenCalledTimes(1);
      expect(status).not.toHaveBeenCalled();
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
      const hook = createTenantPreRunViewHook(makeConfig());
      const params = { EntityName: 'Customers', ExtraFilter: extraFilter } as RunViewParams;

      expect(() => hook(params, makeUser('tenant-abc'))).toThrow(/parenthesis/);
    });

    it('refuses an ExtraFilter that ends inside an unterminated string literal', () => {
      const hook = createTenantPreRunViewHook(makeConfig());
      const params = { EntityName: 'Customers', ExtraFilter: "Name = 'a" } as RunViewParams;

      expect(() => hook(params, makeUser('tenant-abc'))).toThrow(/unterminated/);
    });

    it('refuses an ExtraFilter that contains a comment', () => {
      const hook = createTenantPreRunViewHook(makeConfig());
      const params = { EntityName: 'Customers', ExtraFilter: "Name = 'a' -- note\n" } as RunViewParams;

      expect(() => hook(params, makeUser('tenant-abc'))).toThrow(/comment/);
    });

    it('applies the PostgreSQL rules too when the provider dialect is unknown', () => {
      // The mocked Metadata.Provider here is not a database provider, so the hook reads the filter
      // with every supported dialect.
      const hook = createTenantPreRunViewHook(makeConfig());
      const params = { EntityName: 'Customers', ExtraFilter: 'Name = $$x$$' } as RunViewParams;

      expect(() => hook(params, makeUser('tenant-abc'))).toThrow(/dollar/);
    });

    it('keeps a balanced ExtraFilter and the tenant predicate as separate parenthesized terms', () => {
      const hook = createTenantPreRunViewHook(makeConfig());
      const params = { EntityName: 'Customers', ExtraFilter: "Name = 'a) OR (b' OR Name = 'c'" } as RunViewParams;

      const result = hook(params, makeUser('tenant-abc')) as RunViewParams;
      expect(result.ExtraFilter).toBe("(Name = 'a) OR (b' OR Name = 'c') AND ([OrganizationID] = 'tenant-abc')");
    });
  });

  // ─── PreSave security edge cases ──────────────────────────────────────

  describe('PreSave security', () => {
    function makeEntity(name: string | undefined, value: string | null, isSaved: boolean, oldValue: string | null = value): BaseEntity {
      const field = new EntityField(
        new EntityFieldInfo({ Name: 'OrganizationID', Type: 'nvarchar', AllowsNull: true, AllowUpdateAPI: true, IsVirtual: false }),
        oldValue
      );
      field.ResetOldValue();
      field.Value = value;
      return {
        EntityInfo: name ? new EntityInfo({ Name: name, SchemaName: name === 'Users' ? '__mj' : 'dbo' }) : undefined,
        IsSaved: isSaved,
        GetFieldByName: (col: string) => col === 'OrganizationID' ? field : null,
      } as unknown as BaseEntity;
    }

    it('should reject save with mismatched tenant value in strict mode', () => {
      const hook = createTenantPreSaveHook(makeConfig({ writeProtection: 'strict' }));
      const entity = makeEntity('Customers', "' OR '1'='1", true);
      const result = hook(entity, makeUser('tenant-abc'));
      expect(typeof result).toBe('string');
      expect(result).toContain('Save rejected');
    });

    it('should reject update that attempts to rewrite another tenant record to caller tenant', () => {
      const hook = createTenantPreSaveHook(makeConfig({ writeProtection: 'strict' }));
      const entity = makeEntity('Customers', 'tenant-abc', true, 'tenant-victim');
      const result = hook(entity, makeUser('tenant-abc'));
      expect(typeof result).toBe('string');
      expect(result).toContain('Save rejected');
    });

    it('should reject save when entity has no EntityInfo', () => {
      const hook = createTenantPreSaveHook(makeConfig());
      const entity = makeEntity(undefined, null, false);
      const result = hook(entity, makeUser('tenant-abc'));
      expect(typeof result).toBe('string');
      expect(result).toContain('entity metadata is required');
    });

    it('should reject save when contextUser is missing', () => {
      const hook = createTenantPreSaveHook(makeConfig());
      const entity = makeEntity('Customers', 'tenant-1', true);
      const result = hook(entity, undefined);
      expect(typeof result).toBe('string');
      expect(result).toContain('tenant context is required');
    });

    it('should allow system user without tenant context on save', () => {
      const sysUser = { ID: 'sys-00000000-0000-4000-8000-000000000001', UserRoles: [] } as unknown as UserInfo;
      SetSystemUserLookup(() => sysUser);
      try {
        const hook = createTenantPreSaveHook(makeConfig());
        const entity = makeEntity('Customers', 'tenant-1', true);
        expect(hook(entity, sysUser)).toBe(true);
      } finally {
        SetSystemUserLookup(null);
      }
    });
  });
});
