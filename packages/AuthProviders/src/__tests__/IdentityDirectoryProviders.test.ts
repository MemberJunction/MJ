import { generateKeyPairSync } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  Auth0DirectoryProvider,
  EntraDirectoryProvider,
  GoogleWorkspaceDirectoryProvider,
  WorkOSDirectoryProvider,
} from '../index.js';

function jsonResponse(body: unknown, status = 200): Response {
  const payload = status === 204 || body === undefined ? null : JSON.stringify(body);
  return new Response(payload, {
    status,
    headers: payload === null ? undefined : { 'Content-Type': 'application/json' },
  });
}

describe('WorkOSDirectoryProvider', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('extracts org_id claim from verified JWT claims', () => {
    const provider = new WorkOSDirectoryProvider({
      Name: 'workos',
      Type: 'workos',
      apiKey: 'sk_test_1',
    });
    expect(provider.ExtractExternalTenantID({ org_id: 'org_01ABC' })).toBe('org_01ABC');
    expect(provider.ExtractExternalTenantID({ tid: 'other' })).toBeNull();
    expect(provider.ExtractExternalTenantID(null)).toBeNull();
  });

  it('refuses public email domains before issuing any HTTP call', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const provider = new WorkOSDirectoryProvider({
      Name: 'workos',
      Type: 'workos',
      apiKey: 'sk_test_1',
    });

    const ensureRes = await provider.EnsureExternalOrganization({
      ExternalID: 'org-uuid-1',
      Name: 'Acme',
      EmailDomain: 'gmail.com',
    });
    expect(ensureRes.Success).toBe(false);
    expect(ensureRes.ErrorCode).toBe('INVALID_INPUT');

    const addRes = await provider.AddDomain({
      ExternalOrganizationID: 'org_1',
      Domain: 'outlook.com',
    });
    expect(addRes.Success).toBe(false);
    expect(addRes.ErrorCode).toBe('INVALID_INPUT');
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('creates a new organization with pending domain by default (fail-closed) and verified only when opted in', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(jsonResponse({ message: 'Not Found' }, 404))
      .mockResolvedValueOnce(jsonResponse({ data: [] }, 200))
      .mockResolvedValueOnce(
        jsonResponse(
          {
            id: 'org_01PENDING',
            name: 'Pending Inc',
            external_id: 'ext-pending',
            domains: [{ id: 'org_domain_p', domain: 'pending.org', state: 'pending' }],
          },
          201
        )
      )
      .mockResolvedValueOnce(jsonResponse({ message: 'Not Found' }, 404))
      .mockResolvedValueOnce(jsonResponse({ data: [] }, 200))
      .mockResolvedValueOnce(
        jsonResponse(
          {
            id: 'org_01NEW',
            name: 'Acme Inc',
            external_id: 'ext-1',
            domains: [{ id: 'org_domain_1', domain: 'acme.org', state: 'verified' }],
          },
          201
        )
      );

    const provider = new WorkOSDirectoryProvider({
      Name: 'workos',
      Type: 'workos',
      apiKey: 'sk_test_1',
    });

    // Default: AutoVerifyInitialDomain omitted -> pending
    const pendingRes = await provider.EnsureExternalOrganization({
      ExternalID: 'ext-pending',
      Name: 'Pending Inc',
      EmailDomain: 'pending.org',
    });
    expect(pendingRes.Success).toBe(true);
    const pendingCreateBody = JSON.parse(String(fetchSpy.mock.calls[2][1]?.body)) as Record<string, unknown>;
    expect(pendingCreateBody).toEqual({
      name: 'Pending Inc',
      external_id: 'ext-pending',
      domain_data: [{ domain: 'pending.org', state: 'pending' }],
    });

    // Explicit opt-in -> verified
    const res = await provider.EnsureExternalOrganization({
      ExternalID: 'ext-1',
      Name: 'Acme Inc',
      EmailDomain: 'ACME.ORG',
      AutoVerifyInitialDomain: true,
    });

    expect(res.Success).toBe(true);
    expect(res.Created).toBe(true);
    expect(res.Data?.ExternalOrganizationID).toBe('org_01NEW');
    expect(res.Data?.Domains).toEqual([
      { ID: 'org_domain_1', Domain: 'acme.org', State: 'verified' },
    ]);

    const createCall = fetchSpy.mock.calls[5];
    const parsedBody = JSON.parse(String(createCall[1]?.body)) as Record<string, unknown>;
    expect(parsedBody).toEqual({
      name: 'Acme Inc',
      external_id: 'ext-1',
      domain_data: [{ domain: 'acme.org', state: 'verified' }],
    });
  });

  it('enforces issuer checks, URL/path hardening, ownership checks, pagination, rollback, and global delete guard', async () => {
    // Reject cleartext/userinfo apiBaseUrl (fail-closed ValidateConfig -> false)
    const cleartext = new WorkOSDirectoryProvider({
      Name: 'workos',
      Type: 'workos',
      apiKey: 'sk_test_1',
      apiBaseUrl: 'http://api.workos.com',
    });
    expect(cleartext.ValidateConfig()).toBe(false);
    const userinfo = new WorkOSDirectoryProvider({
      Name: 'workos',
      Type: 'workos',
      apiKey: 'sk_test_1',
      apiBaseUrl: 'https://user:pass@api.workos.com',
    });
    expect(userinfo.ValidateConfig()).toBe(false);

    const provider = new WorkOSDirectoryProvider({
      Name: 'workos',
      Type: 'workos',
      apiKey: 'sk_test_1',
    });

    // Issuer check rejects foreign issuers (including /user_management/ on non-WorkOS hosts, http://, empty/non-string iss) and prototype keys
    expect(provider.ExtractExternalTenantID({ iss: 'https://api.workos.com/user_management/client_1', org_id: 'org_1' })).toBe('org_1');
    expect(provider.ExtractExternalTenantID({ iss: 'https://evil.auth0.com/user_management/client_1', org_id: 'org_1' })).toBeNull();
    expect(provider.ExtractExternalTenantID({ iss: 'http://api.workos.com/user_management/client_1', org_id: 'org_1' })).toBeNull();
    expect(provider.ExtractExternalTenantID({ iss: '', org_id: 'org_1' })).toBeNull();
    expect(provider.ExtractExternalTenantID({ iss: 12345, org_id: 'org_1' })).toBeNull();
    expect(provider.ExtractExternalTenantID({ iss: 'https://evil.auth0.com/', org_id: 'org_1' })).toBeNull();
    expect(provider.ExtractExternalTenantID(Object.create({ org_id: 'org_proto' }) as Record<string, unknown>)).toBeNull();

    // Whitespace ExternalOrganizationID in ProvisionUser is rejected as INVALID_INPUT
    const wsProv = await provider.ProvisionUser({ Email: 'a@acme.org', ExternalOrganizationID: '   ' });
    expect(wsProv.Success).toBe(false);
    expect(wsProv.ErrorCode).toBe('INVALID_INPUT');

    // Reject path traversal
    const badPath = await provider.GetExternalOrganization('../users/admin');
    expect(badPath.Success).toBe(false);
    expect(badPath.ErrorCode).toBe('INVALID_INPUT');

    // Refuse adopting an unlinked org whose domain is pending or shared with another domain
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(jsonResponse({ message: 'Not Found' }, 404))
      .mockResolvedValueOnce(
        jsonResponse(
          {
            data: [
              {
                id: 'org_MULTI',
                name: 'Multi',
                external_id: null,
                domains: [
                  { id: 'd1', domain: 'acme.org', state: 'verified' },
                  { id: 'd2', domain: 'other.org', state: 'verified' },
                ],
              },
            ],
          },
          200
        )
      );
    const multiAdopt = await provider.EnsureExternalOrganization({
      ExternalID: 'my-ext',
      Name: 'Acme',
      EmailDomain: 'acme.org',
    });
    expect(multiAdopt.Success).toBe(false);
    expect(multiAdopt.ErrorCode).toBe('CONFLICT');

    // Refuse adopting an unlinked org whose sole domain is still pending (not verified)
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    fetchSpy.mockClear();
    fetchSpy
      .mockResolvedValueOnce(jsonResponse({ message: 'Not Found' }, 404))
      .mockResolvedValueOnce(
        jsonResponse(
          {
            data: [
              {
                id: 'org_PENDING_ONLY',
                name: 'Pending Org',
                external_id: null,
                domains: [{ id: 'd1', domain: 'pending-only.org', state: 'pending' }],
              },
            ],
          },
          200
        )
      );
    const pendingAdopt = await provider.EnsureExternalOrganization({
      ExternalID: 'my-ext',
      Name: 'Pending Org',
      EmailDomain: 'pending-only.org',
    });
    expect(pendingAdopt.Success).toBe(false);
    expect(pendingAdopt.ErrorCode).toBe('CONFLICT');
    expect(fetchSpy.mock.calls.some((c) => c[1]?.method === 'PUT')).toBe(false);

    // Refuse adopting when multiple candidate organizations reference the domain
    fetchSpy.mockClear();
    fetchSpy
      .mockResolvedValueOnce(jsonResponse({ message: 'Not Found' }, 404))
      .mockResolvedValueOnce(
        jsonResponse(
          {
            data: [
              {
                id: 'org_CAND_1',
                name: 'Cand 1',
                external_id: null,
                domains: [{ id: 'd1', domain: 'shared.org', state: 'verified' }],
              },
              {
                id: 'org_CAND_2',
                name: 'Cand 2',
                external_id: null,
                domains: [{ id: 'd2', domain: 'shared.org', state: 'verified' }],
              },
            ],
          },
          200
        )
      );
    const multiCandAdopt = await provider.EnsureExternalOrganization({
      ExternalID: 'my-ext',
      Name: 'Shared Org',
      EmailDomain: 'shared.org',
    });
    expect(multiCandAdopt.Success).toBe(false);
    expect(multiCandAdopt.ErrorCode).toBe('CONFLICT');
    expect(multiCandAdopt.Message).toMatch(/Multiple WorkOS organizations/i);
    expect(fetchSpy.mock.calls.some((c) => c[1]?.method === 'PUT')).toBe(false);

    // Refuse IDOR VerifyDomain / RemoveDomain / DeprovisionUser when org doesn't own the resource
    fetchSpy.mockResolvedValueOnce(
      jsonResponse({ id: 'org_1', name: 'Org 1', domains: [{ id: 'dom_mine', domain: 'mine.org', state: 'pending' }] }, 200)
    );
    const idorVerify = await provider.VerifyDomain({ ExternalOrganizationID: 'org_1', DomainID: 'dom_foreign' });
    expect(idorVerify.Success).toBe(false);
    expect(idorVerify.ErrorCode).toBe('NOT_FOUND');

    fetchSpy.mockResolvedValueOnce(
      jsonResponse({ id: 'om_foreign', user_id: 'u1', organization_id: 'org_OTHER' }, 200)
    );
    const idorDeprov = await provider.DeprovisionUser({
      ExternalOrganizationID: 'org_1',
      UserID: 'u1',
      MembershipID: 'om_foreign',
    });
    expect(idorDeprov.Success).toBe(false);
    expect(idorDeprov.ErrorCode).toBe('NOT_FOUND');

    // Refuse global user deletion without explicit AllowGlobalUserDelete: true
    const blockedGlobalDel = await provider.DeprovisionUser({ UserID: 'u1' });
    expect(blockedGlobalDel.Success).toBe(false);
    expect(blockedGlobalDel.ErrorCode).toBe('INVALID_INPUT');

    // ProvisionUser rolls back newly created user if membership step fails
    fetchSpy.mockClear();
    fetchSpy
      .mockResolvedValueOnce(jsonResponse({ id: 'user_created', email: 'new@acme.org' }, 201))
      .mockResolvedValueOnce(jsonResponse({ message: 'Org not found' }, 404))
      .mockResolvedValueOnce(jsonResponse(undefined, 204));
    const provFail = await provider.ProvisionUser({
      ExternalOrganizationID: 'org_missing',
      Email: 'new@acme.org',
    });
    expect(provFail.Success).toBe(false);
    expect(fetchSpy.mock.calls[2][1]?.method).toBe('DELETE');
    expect(String(fetchSpy.mock.calls[2][0])).toContain('/user_management/users/user_created');

    // Cursor pagination across 2 pages
    fetchSpy
      .mockResolvedValueOnce(
        jsonResponse(
          {
            data: [{ id: 'om_1', user_id: 'u1', organization_id: 'org_1', status: 'active' }],
            list_metadata: { after: 'cursor_2' },
          },
          200
        )
      )
      .mockResolvedValueOnce(
        jsonResponse(
          {
            data: [{ id: 'om_2', user_id: 'u2', organization_id: 'org_1', status: 'active' }],
            list_metadata: { after: null },
          },
          200
        )
      );
    const paged = await provider.ListMemberships('org_1');
    expect(paged.Success).toBe(true);
    expect(paged.Data?.map((m) => m.ID)).toEqual(['om_1', 'om_2']);

    // Malformed 2xx JSON fails closed
    fetchSpy.mockResolvedValueOnce(
      new Response('not-json{{{', { status: 200, headers: { 'Content-Type': 'application/json' } })
    );
    const badJson = await provider.GetExternalOrganization('org_1');
    expect(badJson.Success).toBe(false);
    expect(badJson.ErrorCode).toBe('UPSTREAM_ERROR');
  });

  it('refuses cross-tenant adoption when an existing org owns the domain under a different external_id', async () => {
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(jsonResponse({ message: 'Not Found' }, 404))
      .mockResolvedValueOnce(
        jsonResponse(
          {
            data: [
              {
                id: 'org_OTHER',
                name: 'Other Tenant',
                external_id: 'different-tenant-uuid',
                domains: [{ id: 'dom_1', domain: 'acme.org', state: 'verified' }],
              },
            ],
          },
          200
        )
      );

    const provider = new WorkOSDirectoryProvider({
      Name: 'workos',
      Type: 'workos',
      apiKey: 'sk_test_1',
    });

    const res = await provider.EnsureExternalOrganization({
      ExternalID: 'my-tenant-uuid',
      Name: 'Acme',
      EmailDomain: 'acme.org',
    });

    expect(res.Success).toBe(false);
    expect(res.ErrorCode).toBe('CONFLICT');
    expect(res.Message).toMatch(/different external organization/i);
  });

  it('adopts an unlinked existing org by domain and sets external_id', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(jsonResponse({ message: 'Not Found' }, 404))
      .mockResolvedValueOnce(
        jsonResponse(
          {
            data: [
              {
                id: 'org_EXISTING',
                name: 'Acme',
                external_id: null,
                domains: [{ id: 'dom_1', domain: 'acme.org', state: 'verified' }],
              },
            ],
          },
          200
        )
      )
      .mockResolvedValueOnce(
        jsonResponse(
          {
            id: 'org_EXISTING',
            name: 'Acme',
            external_id: 'my-tenant-uuid',
            domains: [{ id: 'dom_1', domain: 'acme.org', state: 'verified' }],
          },
          200
        )
      );

    const provider = new WorkOSDirectoryProvider({
      Name: 'workos',
      Type: 'workos',
      apiKey: 'sk_test_1',
    });

    const res = await provider.EnsureExternalOrganization({
      ExternalID: 'my-tenant-uuid',
      Name: 'Acme',
      EmailDomain: 'acme.org',
    });

    expect(res.Success).toBe(true);
    expect(res.Created).toBe(false);
    expect(res.Data?.ExternalOrganizationID).toBe('org_EXISTING');
    expect(fetchSpy.mock.calls[2][1]?.method).toBe('PUT');
  });

  it('adds subsequent domains as pending and supports verify, invite, list, and deprovision', async () => {
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        jsonResponse({ id: 'dom_2', domain: 'subsidiary.org', state: 'pending' }, 201)
      )
      .mockResolvedValueOnce(
        jsonResponse({ id: 'dom_2', domain: 'subsidiary.org', state: 'verified' }, 200)
      )
      .mockResolvedValueOnce(
        jsonResponse(
          { id: 'inv_1', email: 'bob@acme.org', accept_invitation_url: 'https://invite/1', state: 'pending' },
          201
        )
      )
      .mockResolvedValueOnce(
        jsonResponse(
          {
            data: [
              { id: 'om_1', user_id: 'user_1', organization_id: 'org_1', role: { slug: 'admin' }, status: 'active' },
            ],
          },
          200
        )
      )
      .mockResolvedValueOnce(jsonResponse(undefined, 204));

    const provider = new WorkOSDirectoryProvider({
      Name: 'workos',
      Type: 'workos',
      apiKey: 'sk_test_1',
    });

    const added = await provider.AddDomain({ ExternalOrganizationID: 'org_1', Domain: 'subsidiary.org' });
    expect(added.Success).toBe(true);
    expect(added.Data?.State).toBe('pending');

    const verified = await provider.VerifyDomain({ DomainID: 'dom_2' });
    expect(verified.Success).toBe(true);
    expect(verified.Data?.State).toBe('verified');

    const invited = await provider.InviteUser({
      ExternalOrganizationID: 'org_1',
      Email: 'bob@acme.org',
      RoleSlug: 'member',
    });
    expect(invited.Success).toBe(true);
    expect(invited.Data?.InvitationID).toBe('inv_1');

    const members = await provider.ListMemberships('org_1');
    expect(members.Success).toBe(true);
    expect(members.Data?.[0]?.Role).toBe('admin');

    const removed = await provider.DeprovisionUser({ UserID: 'user_1', MembershipID: 'om_1' });
    expect(removed.Success).toBe(true);
  });

  it('surfaces nested API errors cleanly', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      jsonResponse(
        {
          message: 'Validation failed',
          errors: [{ message: 'Domain already claimed by another organization' }],
        },
        422
      )
    );

    const provider = new WorkOSDirectoryProvider({
      Name: 'workos',
      Type: 'workos',
      apiKey: 'sk_test_1',
    });

    const res = await provider.AddDomain({ ExternalOrganizationID: 'org_1', Domain: 'taken.org' });
    expect(res.Success).toBe(false);
    expect(res.ErrorCode).toBe('INVALID_INPUT');
    expect(res.Message).toContain('Domain already claimed by another organization');
  });
});

describe('Auth0DirectoryProvider', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('acquires and caches M2M tokens, manages organizations/members, and reports unsupported domain ops', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      // 1. M2M token acquisition
      .mockResolvedValueOnce(jsonResponse({ access_token: 'mgmt_tok_1', expires_in: 3600 }, 200))
      // 2. GET org by name -> 404
      .mockResolvedValueOnce(jsonResponse({ message: 'Not Found' }, 404))
      // 3. POST org
      .mockResolvedValueOnce(
        jsonResponse(
          { id: 'org_auth0_1', name: 'acme-corp', display_name: 'Acme Corp', metadata: { external_id: 'ext-a1' } },
          201
        )
      )
      // 4. POST invitation (reuses cached token!)
      .mockResolvedValueOnce(
        jsonResponse({ id: 'inv_a1', invitee: { email: 'alice@acme.org' }, invitation_url: 'https://auth0/inv' }, 201)
      )
      // 5. DELETE member
      .mockResolvedValueOnce(jsonResponse(undefined, 204));

    const provider = new Auth0DirectoryProvider({
      Name: 'auth0',
      Type: 'auth0',
      domain: 'acme.us.auth0.com',
      managementClientId: 'm2m_cid',
      managementClientSecret: 'm2m_sec',
      inviteClientId: 'app_cid',
    });

    expect(provider.ExtractExternalTenantID({ org_id: 'org_auth0_1' })).toBe('org_auth0_1');
    expect(provider.Capabilities.SupportsDomainManagement).toBe(false);

    const domainRes = await provider.AddDomain({ ExternalOrganizationID: 'org_auth0_1', Domain: 'acme.org' });
    expect(domainRes.Success).toBe(false);
    expect(domainRes.ErrorCode).toBe('NOT_SUPPORTED');

    const ensured = await provider.EnsureExternalOrganization({ ExternalID: 'ext-a1', Name: 'Acme Corp' });
    expect(ensured.Success).toBe(true);
    expect(ensured.Created).toBe(true);
    expect(ensured.Data?.ExternalOrganizationID).toBe('org_auth0_1');

    const invited = await provider.InviteUser({
      ExternalOrganizationID: 'org_auth0_1',
      Email: 'alice@acme.org',
    });
    expect(invited.Success).toBe(true);
    expect(invited.Data?.InvitationID).toBe('inv_a1');

    const deprov = await provider.DeprovisionUser({
      ExternalOrganizationID: 'org_auth0_1',
      UserID: 'auth0|user1',
    });
    expect(deprov.Success).toBe(true);

    // Token endpoint was called exactly once across 3 operations.
    const tokenCalls = fetchSpy.mock.calls.filter((c) => String(c[0]).includes('/oauth/token'));
    expect(tokenCalls).toHaveLength(1);
  });

  it('hashes ExternalID into org slug, refuses unlinked orgs, retries once on 401, paginates, and rolls back ProvisionUser', async () => {
    const badDomain = new Auth0DirectoryProvider({
      Name: 'auth0',
      Type: 'auth0',
      domain: 'evil.com/path#',
      managementApiToken: 'tok',
    });
    expect(badDomain.ValidateConfig()).toBe(false);

    const provider = new Auth0DirectoryProvider({
      Name: 'auth0',
      Type: 'auth0',
      domain: 'acme.us.auth0.com',
      managementClientId: 'cid',
      managementClientSecret: 'csec',
    });

    // Issuer validation prevents cross-provider claim confusion
    expect(provider.ExtractExternalTenantID({ iss: 'https://acme.us.auth0.com/', org_id: 'org_a' })).toBe('org_a');
    expect(provider.ExtractExternalTenantID({ iss: 'https://api.workos.com/user_management/c1', org_id: 'org_a' })).toBeNull();

    // Refuses adopting an existing org whose metadata.external_id is missing (prevents slug-collision hijack)
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(jsonResponse({ access_token: 'tok_1', expires_in: 3600 }, 200))
      .mockResolvedValueOnce(
        jsonResponse({ id: 'org_collision', name: 'acme-12345678', display_name: 'Other', metadata: {} }, 200)
      );
    const conflict = await provider.EnsureExternalOrganization({ ExternalID: 'ext-a1', Name: 'Acme' });
    expect(conflict.Success).toBe(false);
    expect(conflict.ErrorCode).toBe('CONFLICT');

    // Single 401 retry + checkpoint pagination on ListMemberships
    fetchSpy.mockClear();
    fetchSpy
      .mockResolvedValueOnce(jsonResponse({ message: 'Expired' }, 401))
      .mockResolvedValueOnce(jsonResponse({ access_token: 'tok_2', expires_in: 3600 }, 200))
      .mockResolvedValueOnce(
        jsonResponse({ members: [{ user_id: 'u1', email: 'a@acme.org' }], next: 'chk_2' }, 200)
      )
      .mockResolvedValueOnce(
        jsonResponse({ members: [{ user_id: 'u2', email: 'b@acme.org' }] }, 200)
      );
    const members = await provider.ListMemberships('org_auth0_1');
    expect(members.Success).toBe(true);
    expect(members.Data?.map((m) => m.UserID)).toEqual(['u1', 'u2']);
    expect(fetchSpy.mock.calls.filter((c) => String(c[0]).includes('/oauth/token'))).toHaveLength(1);

    // ProvisionUser compensating rollback on step-2 membership failure
    fetchSpy.mockClear();
    fetchSpy
      .mockResolvedValueOnce(jsonResponse({ user_id: 'auth0|u_new', email: 'c@acme.org' }, 201))
      .mockResolvedValueOnce(jsonResponse({ message: 'Forbidden' }, 403))
      .mockResolvedValueOnce(jsonResponse(undefined, 204));
    const provFail = await provider.ProvisionUser({
      ExternalOrganizationID: 'org_auth0_1',
      Email: 'c@acme.org',
    });
    expect(provFail.Success).toBe(false);
    expect(fetchSpy.mock.calls[2][1]?.method).toBe('DELETE');
    expect(String(fetchSpy.mock.calls[2][0])).toContain('/users/auth0%7Cu_new');
  });

  it('derives a deterministic ExternalID-only org slug so EnsureExternalOrganization stays idempotent across tenant renames', async () => {
    const provider = new Auth0DirectoryProvider({
      Name: 'auth0',
      Type: 'auth0',
      domain: 'acme.us.auth0.com',
      managementApiToken: 'static_tok',
    });

    const createdBySlug = new Map<string, { id: string; name: string; display_name: string; metadata: Record<string, string> }>();
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = init?.method ?? 'GET';
      const byNameMatch = /\/api\/v2\/organizations\/name\/([^/?]+)$/.exec(url);
      if (method === 'GET' && byNameMatch) {
        const slug = decodeURIComponent(byNameMatch[1]);
        const found = createdBySlug.get(slug);
        return found ? jsonResponse(found, 200) : jsonResponse({ message: 'Not Found' }, 404);
      }
      if (method === 'POST' && url.endsWith('/api/v2/organizations')) {
        const body = JSON.parse(String(init?.body)) as {
          name: string;
          display_name: string;
          metadata: Record<string, string>;
        };
        const record = {
          id: `org_created_${createdBySlug.size + 1}`,
          name: body.name,
          display_name: body.display_name,
          metadata: body.metadata,
        };
        createdBySlug.set(body.name, record);
        return jsonResponse(record, 201);
      }
      return jsonResponse({ message: 'Unexpected call' }, 500);
    });

    const first = await provider.EnsureExternalOrganization({
      ExternalID: 'tenant-1',
      Name: 'Acme',
    });
    expect(first.Success).toBe(true);
    expect(first.Created).toBe(true);
    expect(first.Data?.ExternalOrganizationID).toBe('org_created_1');
    expect(first.Data?.Name).toBe('Acme');

    // Verify slug obeys Auth0 constraints (org-<32 lowercase hex>, <= 50 chars) and carries no display name
    const [createdSlug] = Array.from(createdBySlug.keys());
    expect(createdSlug).toMatch(/^org-[0-9a-f]{32}$/);
    expect(createdSlug.length).toBeLessThanOrEqual(50);

    // Renaming the tenant display name must resolve to the SAME Auth0 organization without creating a second one
    const second = await provider.EnsureExternalOrganization({
      ExternalID: 'tenant-1',
      Name: 'Acme Corporation',
    });
    expect(second.Success).toBe(true);
    expect(second.Created).toBe(false);
    expect(second.Data?.ExternalOrganizationID).toBe(first.Data?.ExternalOrganizationID);
    expect(createdBySlug.size).toBe(1);
    expect(fetchSpy.mock.calls.filter((c) => c[1]?.method === 'POST')).toHaveLength(1);
  });
});

describe('EntraDirectoryProvider', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('extracts tid claim, acquires Graph token, manages domains, invites, and disables users', async () => {
    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      // 1. OAuth2 client_credentials token
      .mockResolvedValueOnce(jsonResponse({ access_token: 'graph_tok_1', expires_in: 3600 }, 200))
      // 2. GET /domains
      .mockResolvedValueOnce(
        jsonResponse({ value: [{ id: 'contoso.com', isVerified: true }, { id: 'pending.org', isVerified: false }] }, 200)
      )
      // 3. POST /domains
      .mockResolvedValueOnce(jsonResponse({ id: 'newco.org', isVerified: false }, 201))
      // 4. POST /domains/newco.org/verify
      .mockResolvedValueOnce(jsonResponse({ id: 'newco.org', isVerified: true }, 200))
      // 5. POST /invitations
      .mockResolvedValueOnce(
        jsonResponse({ id: 'entra_inv_1', invitedUserEmailAddress: 'guest@partner.org', inviteRedeemUrl: 'https://login/redeem', status: 'PendingAcceptance' }, 201)
      )
      // 6. PATCH /users/:id (disable)
      .mockResolvedValueOnce(jsonResponse(undefined, 204));

    const provider = new EntraDirectoryProvider({
      Name: 'azure',
      Type: 'msal',
      tenantId: '11111111-2222-3333-4444-555555555555',
      clientId: 'app-id',
      clientSecret: 'app-secret',
      inviteRedirectUrl: 'https://app.contoso.com',
    });

    expect(provider.ExtractExternalTenantID({ tid: '11111111-2222-3333-4444-555555555555' })).toBe(
      '11111111-2222-3333-4444-555555555555'
    );

    const domains = await provider.ListDomains();
    expect(domains.Success).toBe(true);
    expect(domains.Data).toEqual([
      { ID: 'contoso.com', Domain: 'contoso.com', State: 'verified' },
      { ID: 'pending.org', Domain: 'pending.org', State: 'pending' },
    ]);

    const added = await provider.AddDomain({ Domain: 'newco.org' });
    expect(added.Success).toBe(true);
    expect(added.Data?.State).toBe('pending');

    const verified = await provider.VerifyDomain({ DomainID: 'newco.org' });
    expect(verified.Success).toBe(true);
    expect(verified.Data?.State).toBe('verified');

    const invite = await provider.InviteUser({ Email: 'guest@partner.org' });
    expect(invite.Success).toBe(true);
    expect(invite.Data?.InvitationID).toBe('entra_inv_1');

    const disabled = await provider.DeprovisionUser({ UserID: 'entra-user-1' });
    expect(disabled.Success).toBe(true);

    // Token cached across all 5 Graph calls
    expect(fetchSpy.mock.calls.filter((c) => String(c[0]).includes('/oauth2/v2.0/token'))).toHaveLength(1);
  });

  it('enforces tenant boundary, propagates ListDomains errors, follows same-origin nextLink, and prioritizes graphClientId', async () => {
    const provider = new EntraDirectoryProvider({
      Name: 'azure',
      Type: 'msal',
      tenantId: '11111111-2222-3333-4444-555555555555',
      clientId: 'spa-public-client-id',
      graphClientId: 'daemon-graph-client-id',
      graphClientSecret: 'daemon-secret',
      inviteRedirectUrl: 'https://app.contoso.com',
    });

    // Issuer check accepts ONLY this configured Entra tenant over https and rejects foreign Entra tenants or http
    expect(
      provider.ExtractExternalTenantID({
        iss: 'https://login.microsoftonline.com/11111111-2222-3333-4444-555555555555/v2.0',
        tid: '11111111-2222-3333-4444-555555555555',
      })
    ).toBe('11111111-2222-3333-4444-555555555555');
    expect(
      provider.ExtractExternalTenantID({
        iss: 'https://login.microsoftonline.com/99999999-9999-9999-9999-999999999999/v2.0',
        tid: '11111111-2222-3333-4444-555555555555',
      })
    ).toBeNull();
    expect(
      provider.ExtractExternalTenantID({
        iss: 'http://login.microsoftonline.com/11111111-2222-3333-4444-555555555555/v2.0',
        tid: '11111111-2222-3333-4444-555555555555',
      })
    ).toBeNull();

    // Cross-tenant calls are rejected before hitting Graph API
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const wrongTenant = await provider.AddDomain({
      ExternalOrganizationID: '99999999-9999-9999-9999-999999999999',
      Domain: 'contoso.com',
    });
    expect(wrongTenant.Success).toBe(false);
    expect(wrongTenant.ErrorCode).toBe('NOT_FOUND');
    expect(fetchSpy).not.toHaveBeenCalled();

    // Propagates ListDomains error in GetExternalOrganization
    fetchSpy
      .mockResolvedValueOnce(jsonResponse({ access_token: 'tok_ms', expires_in: 3600 }, 200))
      .mockResolvedValueOnce(
        jsonResponse({ value: [{ id: '11111111-2222-3333-4444-555555555555', displayName: 'Contoso' }] }, 200)
      )
      .mockResolvedValueOnce(jsonResponse({ error: { message: 'Access denied' } }, 403));
    const orgFail = await provider.GetExternalOrganization('11111111-2222-3333-4444-555555555555');
    expect(orgFail.Success).toBe(false);
    expect(orgFail.ErrorCode).toBe('UNAUTHORIZED');
    // Verify daemon graphClientId was sent to OAuth token endpoint, not SPA clientId
    expect(String(fetchSpy.mock.calls[0][1]?.body)).toContain('client_id=daemon-graph-client-id');

    // Same-origin @odata.nextLink pagination works, cross-origin nextLink is rejected
    fetchSpy
      .mockResolvedValueOnce(
        jsonResponse(
          {
            value: [{ id: 'u1', mail: 'a@contoso.com', accountEnabled: true }],
            '@odata.nextLink': 'https://graph.microsoft.com/v1.0/users?$skiptoken=page2',
          },
          200
        )
      )
      .mockResolvedValueOnce(
        jsonResponse({ value: [{ id: 'u2', mail: 'b@contoso.com', accountEnabled: false }] }, 200)
      );
    const members = await provider.ListMemberships();
    expect(members.Success).toBe(true);
    expect(members.Data?.map((m) => m.UserID)).toEqual(['u1', 'u2']);

    fetchSpy.mockResolvedValueOnce(
      jsonResponse(
        {
          value: [{ id: 'u1', mail: 'a@contoso.com' }],
          '@odata.nextLink': 'https://attacker.example.com/steal-token',
        },
        200
      )
    );
    const ssrfNext = await provider.ListMemberships();
    expect(ssrfNext.Success).toBe(false);
    expect(ssrfNext.ErrorCode).toBe('UPSTREAM_ERROR');
  });

  it('derives sovereign-cloud token scope from graphBaseUrl, checks default issuer hosts, validates redirect/domains, and retries 401 once', async () => {
    // Sovereign cloud (Azure US Gov) derives scope from graphBaseUrl origin and honors sovereign loginBaseUrl issuer
    const govProvider = new EntraDirectoryProvider({
      Name: 'azure-gov',
      Type: 'msal',
      tenantId: '22222222-3333-4444-5555-666666666666',
      graphClientId: 'gov-cid',
      graphClientSecret: 'gov-secret',
      graphBaseUrl: 'https://graph.microsoft.us/v1.0',
      loginBaseUrl: 'https://login.microsoftonline.us',
    });

    expect(
      govProvider.MatchesIssuer('https://login.microsoftonline.us/22222222-3333-4444-5555-666666666666/v2.0')
    ).toBe(true);
    expect(
      govProvider.MatchesIssuer('https://login.microsoftonline.com/22222222-3333-4444-5555-666666666666/v2.0')
    ).toBe(false);

    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(jsonResponse({ access_token: 'gov_tok_1', expires_in: 3600 }, 200))
      .mockResolvedValueOnce(jsonResponse({ value: [{ id: 'agency.gov', isVerified: true }] }, 200));

    const govDomains = await govProvider.ListDomains();
    expect(govDomains.Success).toBe(true);
    expect(String(fetchSpy.mock.calls[0][0])).toBe(
      'https://login.microsoftonline.us/22222222-3333-4444-5555-666666666666/oauth2/v2.0/token'
    );
    expect(String(fetchSpy.mock.calls[0][1]?.body)).toContain(
      `scope=${encodeURIComponent('https://graph.microsoft.us/.default')}`
    );
    expect(String(fetchSpy.mock.calls[1][0])).toBe('https://graph.microsoft.us/v1.0/domains');

    // Public-cloud default issuer accepts sts.windows.net and rejects foreign hosts
    const pubProvider = new EntraDirectoryProvider({
      Name: 'azure-pub',
      Type: 'msal',
      tenantId: '11111111-2222-3333-4444-555555555555',
      graphClientId: 'pub-cid',
      graphClientSecret: 'pub-secret',
      inviteRedirectUrl: 'http://insecure.example.com', // rejected by ValidateHttpsRedirectUrl
    });
    expect(pubProvider.MatchesIssuer('https://sts.windows.net/11111111-2222-3333-4444-555555555555/')).toBe(true);
    expect(
      pubProvider.MatchesIssuer('https://evil.example.com/11111111-2222-3333-4444-555555555555/v2.0')
    ).toBe(false);

    // Rejects non-HTTPS / javascript / userinfo InviteUser redirect URLs before any HTTP call
    fetchSpy.mockClear();
    const badDefaultRedirect = await pubProvider.InviteUser({ Email: 'guest@partner.org' });
    expect(badDefaultRedirect.Success).toBe(false);
    expect(badDefaultRedirect.ErrorCode).toBe('INVALID_INPUT');

    const httpRedirect = await pubProvider.InviteUser({
      Email: 'guest@partner.org',
      RedirectURL: 'http://app.contoso.com/callback',
    });
    expect(httpRedirect.Success).toBe(false);
    expect(httpRedirect.ErrorCode).toBe('INVALID_INPUT');

    const jsRedirect = await pubProvider.InviteUser({
      Email: 'guest@partner.org',
      RedirectURL: 'javascript:alert(1)',
    });
    expect(jsRedirect.Success).toBe(false);
    expect(jsRedirect.ErrorCode).toBe('INVALID_INPUT');

    // Rejects public email domains and trailing-dot domains in AddDomain and EnsureExternalOrganization before HTTP
    for (const badDomain of ['gmail.com', 'outlook.com', 'contoso.com.']) {
      const addRes = await pubProvider.AddDomain({ Domain: badDomain });
      expect(addRes.Success, `AddDomain(${badDomain})`).toBe(false);
      expect(addRes.ErrorCode).toBe('INVALID_INPUT');
    }
    const badEnsure = await pubProvider.EnsureExternalOrganization({
      ExternalID: 'ext-1',
      Name: 'Contoso',
      EmailDomain: 'gmail.com',
    });
    expect(badEnsure.Success).toBe(false);
    expect(badEnsure.ErrorCode).toBe('INVALID_INPUT');
    expect(fetchSpy).not.toHaveBeenCalled();

    // Retries once on 401 when using dynamic OAuth client_credentials tokens
    fetchSpy
      .mockResolvedValueOnce(jsonResponse({ access_token: 'tok_expired', expires_in: 3600 }, 200))
      .mockResolvedValueOnce(jsonResponse({ error: { message: 'InvalidAuthenticationToken' } }, 401))
      .mockResolvedValueOnce(jsonResponse({ access_token: 'tok_refreshed', expires_in: 3600 }, 200))
      .mockResolvedValueOnce(jsonResponse({ value: [{ id: 'contoso.com', isVerified: true }] }, 200));

    const retried = await pubProvider.ListDomains();
    expect(retried.Success).toBe(true);
    expect(retried.Data).toEqual([{ ID: 'contoso.com', Domain: 'contoso.com', State: 'verified' }]);
    expect(fetchSpy.mock.calls.filter((c) => String(c[0]).includes('/oauth2/v2.0/token'))).toHaveLength(2);
    const retryHeaders = fetchSpy.mock.calls[3][1]?.headers as Record<string, string>;
    expect(retryHeaders.Authorization).toBe('Bearer tok_refreshed');
  });
});

describe('GoogleWorkspaceDirectoryProvider', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('extracts hd claim, signs RS256 service-account JWT assertion, manages domains, and suspends users', async () => {
    const { privateKey } = generateKeyPairSync('rsa', {
      modulusLength: 2048,
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
      publicKeyEncoding: { type: 'spki', format: 'pem' },
    });

    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      // 1. OAuth2 JWT-bearer exchange
      .mockResolvedValueOnce(jsonResponse({ access_token: 'google_tok_1', expires_in: 3600 }, 200))
      // 2. GET domains
      .mockResolvedValueOnce(
        jsonResponse({ domains: [{ domainName: 'acme.org', verified: true }] }, 200)
      )
      // 3. POST domains
      .mockResolvedValueOnce(jsonResponse({ domainName: 'branch.acme.org', verified: false }, 200))
      // 4. PUT user suspend
      .mockResolvedValueOnce(jsonResponse({ id: 'g_user_1', primaryEmail: 'bob@acme.org', suspended: true }, 200));

    const provider = new GoogleWorkspaceDirectoryProvider({
      Name: 'google',
      Type: 'google',
      serviceAccountEmail: 'dir-sa@my-project.iam.gserviceaccount.com',
      serviceAccountPrivateKey: privateKey,
      delegatedAdminEmail: 'admin@acme.org',
    });

    expect(provider.ExtractExternalTenantID({ hd: 'acme.org' })).toBe('acme.org');
    expect(provider.Capabilities.SupportsInvitations).toBe(false);

    const inviteRes = await provider.InviteUser({ Email: 'bob@acme.org' });
    expect(inviteRes.Success).toBe(false);
    expect(inviteRes.ErrorCode).toBe('NOT_SUPPORTED');

    const domains = await provider.ListDomains();
    expect(domains.Success).toBe(true);
    expect(domains.Data).toEqual([{ ID: 'acme.org', Domain: 'acme.org', State: 'verified' }]);

    const added = await provider.AddDomain({ Domain: 'branch.acme.org' });
    expect(added.Success).toBe(true);
    expect(added.Data?.State).toBe('pending');

    const suspended = await provider.DeprovisionUser({ UserID: 'bob@acme.org' });
    expect(suspended.Success).toBe(true);

    const tokenCall = fetchSpy.mock.calls[0];
    expect(String(tokenCall[0])).toBe('https://oauth2.googleapis.com/token');
    expect(String(tokenCall[1]?.body)).toContain('grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Ajwt-bearer');
    expect(String(tokenCall[1]?.body)).toContain('assertion=');
  });

  it('enforces tenant boundary, issuer check, ListDomains error propagation, and pageToken pagination', async () => {
    const provider = new GoogleWorkspaceDirectoryProvider({
      Name: 'google',
      Type: 'google',
      accessToken: 'ya29.static',
      customerId: 'C012345',
      hostedDomain: 'acme.org',
    });

    expect(provider.ExtractExternalTenantID({ iss: 'https://accounts.google.com', hd: 'acme.org' })).toBe('acme.org');
    expect(provider.ExtractExternalTenantID({ iss: 'https://evil.example.com', hd: 'acme.org' })).toBeNull();

    // Tenant mismatch rejected after resolving customer targets
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    fetchSpy.mockResolvedValueOnce(jsonResponse({ id: 'C012345', customerDomain: 'acme.org' }, 200));
    const wrongTenant = await provider.AddDomain({ ExternalOrganizationID: 'other.org', Domain: 'sub.acme.org' });
    expect(wrongTenant.Success).toBe(false);
    expect(wrongTenant.ErrorCode).toBe('NOT_FOUND');

    // ListDomains failure propagates through GetExternalOrganization
    fetchSpy
      .mockResolvedValueOnce(jsonResponse({ id: 'C012345', customerDomain: 'acme.org' }, 200))
      .mockResolvedValueOnce(jsonResponse({ error: { message: 'Forbidden' } }, 403));
    const orgFail = await provider.GetExternalOrganization('acme.org');
    expect(orgFail.Success).toBe(false);
    expect(orgFail.ErrorCode).toBe('UNAUTHORIZED');

    // Pagination across 2 pages via nextPageToken
    fetchSpy
      .mockResolvedValueOnce(
        jsonResponse(
          { users: [{ id: 'g1', primaryEmail: 'a@acme.org', suspended: false }], nextPageToken: 'tok_p2' },
          200
        )
      )
      .mockResolvedValueOnce(
        jsonResponse({ users: [{ id: 'g2', primaryEmail: 'b@acme.org', suspended: true }] }, 200)
      );
    const users = await provider.ListMemberships('acme.org');
    expect(users.Success).toBe(true);
    expect(users.Data?.map((m) => m.UserID)).toEqual(['g1', 'g2']);

    // Default customerId='my_customer' + hostedDomain works end-to-end in GetExternalOrganization
    const defaultCustomerProvider = new GoogleWorkspaceDirectoryProvider({
      Name: 'google-default',
      Type: 'google',
      accessToken: 'ya29.static',
      hostedDomain: 'acme.org',
    });
    fetchSpy
      .mockResolvedValueOnce(jsonResponse({ id: 'C099999', customerDomain: 'acme.org' }, 200))
      .mockResolvedValueOnce(jsonResponse({ domains: [{ domainName: 'acme.org', verified: true }] }, 200));
    const orgOk = await defaultCustomerProvider.GetExternalOrganization('acme.org');
    expect(orgOk.Success).toBe(true);
    expect(orgOk.Data?.ExternalOrganizationID).toBe('acme.org');

    // When hostedDomain is omitted and customerId='my_customer', foreign tenant ID fails closed via customer lookup
    const unpinnedProvider = new GoogleWorkspaceDirectoryProvider({
      Name: 'google-unpinned',
      Type: 'google',
      accessToken: 'ya29.static',
    });
    fetchSpy.mockResolvedValueOnce(
      jsonResponse({ id: 'C099999', customerDomain: 'acme.org' }, 200)
    );
    const foreignBlocked = await unpinnedProvider.AddDomain({
      ExternalOrganizationID: 'other.org',
      Domain: 'sub.other.org',
    });
    expect(foreignBlocked.Success).toBe(false);
    expect(foreignBlocked.ErrorCode).toBe('NOT_FOUND');
  });

  it('keeps tenant matching consistent across GetExternalOrganization and ListDomains when hostedDomain is a secondary domain', async () => {
    const provider = new GoogleWorkspaceDirectoryProvider({
      Name: 'google-secondary',
      Type: 'google',
      accessToken: 'ya29.static',
      hostedDomain: 'sub.example.com',
    });

    const customerPayload = {
      id: 'C077777',
      customerDomain: 'example.com',
      postalAddress: { organizationName: 'Example Corp' },
    };
    const domainsPayload = {
      domains: [
        { domainName: 'example.com', verified: true },
        { domainName: 'sub.example.com', verified: true },
      ],
    };

    const fetchSpy = vi.spyOn(globalThis, 'fetch');

    // 1. ListDomains by primary domain resolves customer once and allows example.com
    fetchSpy
      .mockResolvedValueOnce(jsonResponse(customerPayload, 200))
      .mockResolvedValueOnce(jsonResponse(domainsPayload, 200));
    const listByPrimary = await provider.ListDomains('example.com');
    expect(listByPrimary.Success).toBe(true);
    expect(listByPrimary.Data?.map((d) => d.Domain)).toEqual(['example.com', 'sub.example.com']);

    // 2. ListDomains by configured secondary hostedDomain and resolved customer ID both succeed without extra /customers call
    fetchSpy
      .mockResolvedValueOnce(jsonResponse(domainsPayload, 200))
      .mockResolvedValueOnce(jsonResponse(domainsPayload, 200));
    expect((await provider.ListDomains('sub.example.com')).Success).toBe(true);
    expect((await provider.ListDomains('C077777')).Success).toBe(true);

    // 3. GetExternalOrganization agrees for both secondary hostedDomain and primary customerDomain
    fetchSpy
      .mockResolvedValueOnce(jsonResponse(customerPayload, 200))
      .mockResolvedValueOnce(jsonResponse(domainsPayload, 200))
      .mockResolvedValueOnce(jsonResponse(customerPayload, 200))
      .mockResolvedValueOnce(jsonResponse(domainsPayload, 200));
    const orgBySecondary = await provider.GetExternalOrganization('sub.example.com');
    expect(orgBySecondary.Success).toBe(true);
    expect(orgBySecondary.Data?.ExternalOrganizationID).toBe('example.com');

    const orgByPrimary = await provider.GetExternalOrganization('example.com');
    expect(orgByPrimary.Success).toBe(true);
    expect(orgByPrimary.Data?.ExternalOrganizationID).toBe('example.com');

    // 4. Foreign tenants are still refused consistently by both methods
    const listForeign = await provider.ListDomains('foreign.org');
    expect(listForeign.Success).toBe(false);
    expect(listForeign.ErrorCode).toBe('NOT_FOUND');

    fetchSpy.mockResolvedValueOnce(jsonResponse(customerPayload, 200));
    const orgForeign = await provider.GetExternalOrganization('foreign.org');
    expect(orgForeign.Success).toBe(false);
    expect(orgForeign.ErrorCode).toBe('NOT_FOUND');
  });

  it('rejects public and trailing-dot domains before HTTP and retries once on 401 with service-account tokens', async () => {
    const { privateKey } = generateKeyPairSync('rsa', {
      modulusLength: 2048,
      privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
      publicKeyEncoding: { type: 'spki', format: 'pem' },
    });

    const provider = new GoogleWorkspaceDirectoryProvider({
      Name: 'google-sa-retry',
      Type: 'google',
      serviceAccountEmail: 'dir-sa@my-project.iam.gserviceaccount.com',
      serviceAccountPrivateKey: privateKey,
      delegatedAdminEmail: 'admin@acme.org',
      hostedDomain: 'acme.org',
    });

    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    for (const badDomain of ['gmail.com', 'yahoo.com', 'acme.org.']) {
      const res = await provider.AddDomain({ ExternalOrganizationID: 'acme.org', Domain: badDomain });
      expect(res.Success, `AddDomain(${badDomain})`).toBe(false);
      expect(res.ErrorCode).toBe('INVALID_INPUT');
    }
    expect(fetchSpy).not.toHaveBeenCalled();

    // 401 triggers single token invalidation + re-exchange + retry
    fetchSpy
      .mockResolvedValueOnce(jsonResponse({ access_token: 'g_tok_1', expires_in: 3600 }, 200))
      .mockResolvedValueOnce(jsonResponse({ error: { message: 'Invalid Credentials' } }, 401))
      .mockResolvedValueOnce(jsonResponse({ access_token: 'g_tok_2', expires_in: 3600 }, 200))
      .mockResolvedValueOnce(jsonResponse({ domains: [{ domainName: 'acme.org', verified: true }] }, 200));

    const res = await provider.ListDomains('acme.org');
    expect(res.Success).toBe(true);
    expect(res.Data).toEqual([{ ID: 'acme.org', Domain: 'acme.org', State: 'verified' }]);
    expect(fetchSpy.mock.calls.filter((c) => String(c[0]) === 'https://oauth2.googleapis.com/token')).toHaveLength(2);
    const retryHeaders = fetchSpy.mock.calls[3][1]?.headers as Record<string, string>;
    expect(retryHeaders.Authorization).toBe('Bearer g_tok_2');
  });
});
