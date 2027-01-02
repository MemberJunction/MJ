import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { EntityInfo, IMetadataProvider, UserInfo } from '@memberjunction/core';
import { DefaultUserDelegatedOAuthTokenResolver } from '@memberjunction/core-actions';
import type { MJInboxAccountEntity, MJInboxChannelTypeEntity } from '@memberjunction/core-entities';
import {
  ClearInboxPersonProfileCache,
  ResolveInboxPersonProfile,
  type InboxPersonProfileDependencies,
} from '../engine/inbox-person-profile.js';

const ACCOUNT_ID = '11111111-1111-4111-8111-111111111111';
const CHANNEL_TYPE_ID = '22222222-2222-4222-8222-222222222222';
const CONNECTED_ACCOUNT_ID = '33333333-3333-4333-8333-333333333333';
const USER_A: UserInfo = {
  ID: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
  Name: 'Claire Dubois',
  Email: 'claire@acme.example',
} as UserInfo;
const USER_B: UserInfo = {
  ID: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb',
  Name: 'Marco Bellini',
  Email: 'marco@acme.example',
} as UserInfo;

interface MockFieldSpec {
  Name: string;
  IsPrimaryKey?: boolean;
  IsNameField?: boolean;
  ExtendedType?: string;
  DefaultInView?: boolean;
  IncludeInUserSearchAPI?: boolean;
}

interface MockEntitySpec {
  ID: string;
  Name: string;
  Icon?: string | null;
  CanReadByUser?: (user: UserInfo) => boolean;
  DeniedReadFieldsByUser?: (user: UserInfo) => Set<string>;
  Fields: MockFieldSpec[];
  Rows: Array<Record<string, unknown>>;
}

function createMockEntityInfo(spec: MockEntitySpec): EntityInfo {
  const fields = spec.Fields.map((f) => ({
    Name: f.Name,
    CodeName: f.Name,
    IsPrimaryKey: Boolean(f.IsPrimaryKey),
    IsNameField: Boolean(f.IsNameField),
    ExtendedType: f.ExtendedType ?? null,
    DefaultInView: Boolean(f.DefaultInView),
    IncludeInUserSearchAPI: Boolean(f.IncludeInUserSearchAPI),
  }));
  const primaryKeys = fields.filter((f) => f.IsPrimaryKey);
  return {
    ID: spec.ID,
    Name: spec.Name,
    Status: 'Active',
    IncludeInAPI: true,
    Icon: spec.Icon ?? null,
    Fields: fields,
    PrimaryKeys: primaryKeys,
    FirstPrimaryKey: primaryKeys[0] ?? null,
    EffectiveReadFieldSecurityApplies: Boolean(spec.DeniedReadFieldsByUser),
    GetEffectiveDeniedReadFields: (u: UserInfo) =>
      spec.DeniedReadFieldsByUser ? spec.DeniedReadFieldsByUser(u) : new Set<string>(),
    GetUserPermisions: (u: UserInfo) => ({
      CanRead: spec.CanReadByUser ? spec.CanReadByUser(u) : true,
    }),
  } as unknown as EntityInfo;
}

function createMockProvider(entitySpecs: MockEntitySpec[]): IMetadataProvider {
  const entities = entitySpecs.map(createMockEntityInfo);
  const byName = new Map<string, { Entity: EntityInfo; Spec: MockEntitySpec }>();
  for (let i = 0; i < entities.length; i++) {
    byName.set(entities[i]!.Name.toLowerCase(), { Entity: entities[i]!, Spec: entitySpecs[i]! });
  }

  const runSingleView = async (
    params: { EntityName?: string; Fields?: string[]; ExtraFilter?: string },
    user?: UserInfo,
  ) => {
    const entry = byName.get((params.EntityName ?? '').trim().toLowerCase());
    if (!entry) {
      return { Success: true, Results: [] };
    }
    if (user && entry.Spec.CanReadByUser && !entry.Spec.CanReadByUser(user)) {
      return { Success: false, Results: [], ErrorMessage: 'Permission denied' };
    }
    const filter = (params.ExtraFilter ?? '').toLowerCase();
    const matched = entry.Spec.Rows.filter((row) => {
      if (!filter) return true;
      return Object.values(row).some(
        (val) => typeof val === 'string' && filter.includes(`'${val.toLowerCase()}'`),
      );
    });
    const selected = matched.map((row) => {
      if (!params.Fields || params.Fields.length === 0) return { ...row };
      const projected: Record<string, unknown> = {};
      for (const f of params.Fields) {
        if (f in row) projected[f] = row[f];
      }
      return projected;
    });
    return { Success: true, Results: selected };
  };

  return {
    Entities: entities,
    EntityByName: (name: string) => byName.get(name.trim().toLowerCase())?.Entity,
    RunView: runSingleView,
    RunViews: async (
      paramsList: Array<{ EntityName?: string; Fields?: string[]; ExtraFilter?: string }>,
      user?: UserInfo,
    ) => Promise.all(paramsList.map((p) => runSingleView(p, user))),
  } as unknown as IMetadataProvider;
}

function createDeps(driverClass: string, avatarDataUrl: string | null = null): InboxPersonProfileDependencies {
  const account = {
    ID: ACCOUNT_ID,
    ChannelTypeID: CHANNEL_TYPE_ID,
    IsActive: true,
    UserConnectedAccountID: CONNECTED_ACCOUNT_ID,
    AddressOrHandle: 'claire@acme.example',
  } as unknown as MJInboxAccountEntity;
  const channelType = {
    ID: CHANNEL_TYPE_ID,
    DriverClass: driverClass,
    IsActive: true,
  } as unknown as MJInboxChannelTypeEntity;

  return {
    LoadAccount: vi.fn(async () => account),
    LoadChannelType: vi.fn(async () => channelType),
    GetParticipantAvatar: vi.fn(async () => ({ Success: true, DataUrl: avatarDataUrl })),
  };
}

describe('ResolveInboxPersonProfile (server provider enrichment + FLS-safe MJ linked records)', () => {
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    ClearInboxPersonProfileCache();
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
    ClearInboxPersonProfileCache();
  });

  it('enriches Microsoft 365 person profile from Graph /users/{id} and reuses participant avatar cache', async () => {
    const fetchedUrls: string[] = [];
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      fetchedUrls.push(url);
      return new Response(
        JSON.stringify({
          displayName: 'Elena Rossi',
          jobTitle: 'VP of Engineering',
          department: 'Platform',
          companyName: 'Acme Corp',
          mail: 'elena@acme.example',
          businessPhones: ['+1 555-0100'],
          mobilePhone: '+1 555-0199',
          officeLocation: 'Bldg 4 / Zurich',
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }) as typeof fetch;

    vi.spyOn(
      DefaultUserDelegatedOAuthTokenResolver.prototype,
      'ResolveTokenForCommunicationProvider',
    ).mockResolvedValue({
      ConnectedAccountID: CONNECTED_ACCOUNT_ID,
      AccessToken: 'graph-access-token',
      ExpiresAt: new Date(Date.now() + 3_600_000),
      Provider: 'Microsoft Graph',
    } as never);

    const provider = createMockProvider([]);
    const deps = createDeps('OutlookGraph', 'data:image/jpeg;base64,RUxFTkE=');

    const res = await ResolveInboxPersonProfile(
      provider,
      USER_A,
      {
        Email: 'elena@acme.example',
        DisplayName: 'Elena',
        AccountID: ACCOUNT_ID,
        ProviderType: 'OutlookGraph',
      },
      deps,
    );

    expect(res.Success).toBe(true);
    expect(res.Cached).toBe(false);
    expect(res.Profile.ProviderEnriched).toBe(true);
    expect(res.Profile.ProviderSource).toBe('MicrosoftGraph');
    expect(res.Profile.DisplayName).toBe('Elena Rossi');
    expect(res.Profile.JobTitle).toBe('VP of Engineering');
    expect(res.Profile.Department).toBe('Platform');
    expect(res.Profile.CompanyName).toBe('Acme Corp');
    expect(res.Profile.BusinessPhones).toEqual(['+1 555-0100']);
    expect(res.Profile.MobilePhone).toBe('+1 555-0199');
    expect(res.Profile.OfficeLocation).toBe('Bldg 4 / Zurich');
    expect(res.Profile.AvatarDataUrl).toBe('data:image/jpeg;base64,RUxFTkE=');
    expect(res.Profile.IsExternal).toBe(false);
    expect(deps.GetParticipantAvatar).toHaveBeenCalledTimes(1);
    expect(fetchedUrls[0]).toContain('/users/elena%40acme.example');
  });

  it('falls back from Microsoft Graph /users/{id} 404 -> /users?$filter -> /me/contacts', async () => {
    const fetchedUrls: string[] = [];
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      fetchedUrls.push(url);
      if (url.includes('/me/contacts')) {
        return new Response(
          JSON.stringify({
            value: [
              {
                displayName: 'Nadia Patel',
                jobTitle: 'Managing Partner',
                companyName: 'Partner Ventures',
                emailAddresses: [{ address: 'nadia@partner.io' }],
                businessPhones: ['+1 415-555-2211'],
                officeLocation: 'San Francisco',
              },
            ],
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        );
      }
      if (url.includes('/users?')) {
        return new Response(JSON.stringify({ value: [] }), { status: 200 });
      }
      return new Response('Not Found', { status: 404 });
    }) as typeof fetch;

    vi.spyOn(
      DefaultUserDelegatedOAuthTokenResolver.prototype,
      'ResolveTokenForCommunicationProvider',
    ).mockResolvedValue({
      ConnectedAccountID: CONNECTED_ACCOUNT_ID,
      AccessToken: 'graph-access-token',
      ExpiresAt: new Date(Date.now() + 3_600_000),
      Provider: 'Microsoft Graph',
    } as never);

    const res = await ResolveInboxPersonProfile(
      createMockProvider([]),
      USER_A,
      { Email: 'nadia@partner.io', AccountID: ACCOUNT_ID },
      createDeps('OutlookGraph'),
    );

    expect(res.Success).toBe(true);
    expect(res.Profile.ProviderEnriched).toBe(true);
    expect(res.Profile.CompanyName).toBe('Partner Ventures');
    expect(res.Profile.BusinessPhones).toEqual(['+1 415-555-2211']);
    expect(res.Profile.IsExternal).toBe(true);
    expect(fetchedUrls.some((u) => u.includes('/me/contacts'))).toBe(true);
  });

  it('enriches Google Workspace person via People API with exact-email matching and falls back to searchContacts', async () => {
    const fetchedUrls: string[] = [];
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      fetchedUrls.push(url);
      if (url.includes('searchDirectoryPeople')) {
        // Return a fuzzy non-matching email — must NOT be attached to the requested person!
        return new Response(
          JSON.stringify({
            people: [
              {
                names: [{ displayName: 'Wrong Person' }],
                emailAddresses: [{ value: 'wrong@acme.example' }],
                phoneNumbers: [{ value: '+1 999-000-0000', type: 'work' }],
              },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({
          results: [
            {
              person: {
                names: [{ displayName: 'Samira Haddad' }],
                emailAddresses: [{ value: 'samira@vendor.example' }],
                phoneNumbers: [
                  { value: '+1 212-555-0144', type: 'work' },
                  { value: '+1 212-555-0188', type: 'mobile' },
                ],
                organizations: [
                  { name: 'Vendor Co', title: 'Account Director', department: 'Enterprise' },
                ],
                locations: [{ value: 'New York, NY' }],
                photos: [{ url: 'https://lh3.googleusercontent.com/samira.jpg', default: false }],
              },
            },
          ],
        }),
        { status: 200 },
      );
    }) as typeof fetch;

    vi.spyOn(
      DefaultUserDelegatedOAuthTokenResolver.prototype,
      'ResolveTokenForCommunicationProvider',
    ).mockResolvedValue({
      ConnectedAccountID: CONNECTED_ACCOUNT_ID,
      AccessToken: 'google-token',
      ExpiresAt: new Date(Date.now() + 3_600_000),
      Provider: 'Gmail',
    } as never);

    const res = await ResolveInboxPersonProfile(
      createMockProvider([]),
      USER_A,
      { Email: 'samira@vendor.example', AccountID: ACCOUNT_ID },
      createDeps('Gmail'),
    );

    expect(res.Success).toBe(true);
    expect(res.Profile.ProviderEnriched).toBe(true);
    expect(res.Profile.ProviderSource).toBe('GooglePeople');
    expect(res.Profile.DisplayName).toBe('Samira Haddad');
    expect(res.Profile.JobTitle).toBe('Account Director');
    expect(res.Profile.Department).toBe('Enterprise');
    expect(res.Profile.CompanyName).toBe('Vendor Co');
    expect(res.Profile.BusinessPhones).toEqual(['+1 212-555-0144']);
    expect(res.Profile.MobilePhone).toBe('+1 212-555-0188');
    expect(res.Profile.OfficeLocation).toBe('New York, NY');
    expect(res.Profile.AvatarDataUrl).toBe('https://lh3.googleusercontent.com/samira.jpg');
    expect(fetchedUrls.some((u) => u.includes('searchDirectoryPeople'))).toBe(true);
    expect(fetchedUrls.some((u) => u.includes('searchContacts'))).toBe(true);
  });

  it('enriches Slack profile via users.info / users.lookupByEmail and fails soft on missing_scope', async () => {
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('users.info')) {
        return new Response(JSON.stringify({ ok: false, error: 'missing_scope' }), { status: 200 });
      }
      if (url.includes('users.lookupByEmail')) {
        return new Response(
          JSON.stringify({
            ok: true,
            user: {
              id: 'U123456',
              real_name: 'Devon Brooks',
              tz_label: 'Pacific Daylight Time',
              is_restricted: true,
              profile: {
                email: 'devon@partner.example',
                title: 'Solutions Architect',
                phone: '+1 206-555-0177',
                image_192: 'https://avatars.slack-edge.com/devon.png',
              },
            },
          }),
          { status: 200 },
        );
      }
      return new Response('Not Found', { status: 404 });
    }) as typeof fetch;

    vi.spyOn(
      DefaultUserDelegatedOAuthTokenResolver.prototype,
      'ResolveTokenForCommunicationProvider',
    ).mockResolvedValue({
      ConnectedAccountID: CONNECTED_ACCOUNT_ID,
      AccessToken: 'slack-token',
      ExpiresAt: new Date(Date.now() + 3_600_000),
      Provider: 'Slack',
    } as never);

    const res = await ResolveInboxPersonProfile(
      createMockProvider([]),
      USER_A,
      { ExternalUserID: 'U123456', Email: 'devon@partner.example', AccountID: ACCOUNT_ID },
      createDeps('Slack'),
    );

    expect(res.Success).toBe(true);
    expect(res.Profile.ProviderEnriched).toBe(true);
    expect(res.Profile.ProviderSource).toBe('Slack');
    expect(res.Profile.DisplayName).toBe('Devon Brooks');
    expect(res.Profile.JobTitle).toBe('Solutions Architect');
    expect(res.Profile.BusinessPhones).toEqual(['+1 206-555-0177']);
    expect(res.Profile.IsExternal).toBe(true);
    expect(res.Profile.AvatarDataUrl).toBe('https://avatars.slack-edge.com/devon.png');
  });

  it('fails soft on HTTP 403 missing Graph scope, resolves FLS-safe MJ linked records, and isolates cache per user', async () => {
    globalThis.fetch = vi.fn(async () => new Response('Forbidden', { status: 403 })) as typeof fetch;
    vi.spyOn(
      DefaultUserDelegatedOAuthTokenResolver.prototype,
      'ResolveTokenForCommunicationProvider',
    ).mockResolvedValue({
      ConnectedAccountID: CONNECTED_ACCOUNT_ID,
      AccessToken: 'limited-token',
      ExpiresAt: new Date(Date.now() + 3_600_000),
      Provider: 'Microsoft Graph',
    } as never);

    const SECRET_SALARY = '$425,000-CONFIDENTIAL-COMP';
    const provider = createMockProvider([
      {
        ID: 'ent-users',
        Name: 'MJ: Users',
        Icon: 'fa-solid fa-user',
        Fields: [
          { Name: 'ID', IsPrimaryKey: true },
          { Name: 'Name', IsNameField: true, DefaultInView: true },
          { Name: 'Email', ExtendedType: 'Email', DefaultInView: true },
          { Name: 'Title', DefaultInView: true },
        ],
        Rows: [
          {
            ID: 'user-elena-1',
            Name: 'Elena Rossi',
            Email: 'elena@acme.example',
            Title: 'Staff Engineer',
          },
        ],
      },
      {
        ID: 'ent-contacts',
        Name: 'Customer Contacts',
        Icon: 'fa-solid fa-address-book',
        // USER_B is denied Read on Compensation; USER_A is allowed.
        DeniedReadFieldsByUser: (u) =>
          u.ID === USER_B.ID ? new Set(['compensation']) : new Set<string>(),
        Fields: [
          { Name: 'ContactCode', IsPrimaryKey: true },
          { Name: 'TenantCode', IsPrimaryKey: true },
          { Name: 'FullName', IsNameField: true, DefaultInView: true },
          { Name: 'WorkEmail', ExtendedType: 'Email', DefaultInView: true },
          { Name: 'Department', DefaultInView: true },
          { Name: 'Compensation', DefaultInView: true },
        ],
        Rows: [
          {
            ContactCode: 'C-42',
            TenantCode: 'EU',
            FullName: 'Elena Rossi',
            WorkEmail: 'elena@acme.example',
            Department: 'Platform',
            Compensation: SECRET_SALARY,
          },
        ],
      },
      {
        ID: 'ent-secret',
        Name: 'Restricted VIP List',
        CanReadByUser: (u) => u.ID === USER_A.ID,
        Fields: [
          { Name: 'ID', IsPrimaryKey: true },
          { Name: 'DisplayName', IsNameField: true },
          { Name: 'Email', ExtendedType: 'Email' },
        ],
        Rows: [{ ID: 'vip-1', DisplayName: 'Elena VIP', Email: 'elena@acme.example' }],
      },
    ]);

    const deps = createDeps('OutlookGraph');

    // Restricted caller (USER_B) MUST NOT see Compensation value OR Restricted VIP List record!
    const resB = await ResolveInboxPersonProfile(
      provider,
      USER_B,
      { Email: 'elena@acme.example', DisplayName: 'Elena', AccountID: ACCOUNT_ID },
      deps,
    );
    expect(resB.Success).toBe(true);
    expect(resB.Profile.ProviderEnriched).toBe(false);
    expect(JSON.stringify(resB)).not.toContain(SECRET_SALARY);
    expect(resB.Profile.LinkedRecords.some((r) => r.EntityName === 'Restricted VIP List')).toBe(false);

    // Composite PK record uses ToCompactURLSegment() instead of assuming column 'ID'!
    const contactRec = resB.Profile.LinkedRecords.find((r) => r.EntityName === 'Customer Contacts');
    expect(contactRec).toBeDefined();
    expect(contactRec!.RecordID).toBe('ContactCode|C-42||TenantCode|EU');
    expect(contactRec!.Icon).toBe('fa-solid fa-address-book');

    // Domain entity sorts ahead of MJ: Users
    expect(resB.Profile.LinkedRecords[0]?.EntityName).toBe('Customer Contacts');
    expect(resB.Profile.LinkedRecords[1]?.EntityName).toBe('MJ: Users');

    // Second call for USER_B hits per-user cache
    const resBCached = await ResolveInboxPersonProfile(
      provider,
      USER_B,
      { Email: 'elena@acme.example', DisplayName: 'Elena', AccountID: ACCOUNT_ID },
      deps,
    );
    expect(resBCached.Cached).toBe(true);

    // USER_A MUST NOT receive USER_B's cached result — sees Restricted VIP List + Compensation!
    const resA = await ResolveInboxPersonProfile(
      provider,
      USER_A,
      { Email: 'elena@acme.example', DisplayName: 'Elena', AccountID: ACCOUNT_ID },
      deps,
    );
    expect(resA.Cached).toBe(false);
    expect(resA.Profile.LinkedRecords.some((r) => r.EntityName === 'Restricted VIP List')).toBe(true);
  });

  it('supports per-user cache invalidation, BypassCache, and refuses to cache transient HTTP 500 failures', async () => {
    let fetchAttempt = 0;
    globalThis.fetch = vi.fn(async () => {
      fetchAttempt++;
      if (fetchAttempt <= 3) {
        // First lookup: direct + filter + contacts all hit transient 500.
        return new Response('Upstream Unavailable', { status: 503 });
      }
      return new Response(
        JSON.stringify({
          displayName: 'Elena Rossi',
          jobTitle: 'Principal Engineer',
          mail: 'elena@acme.example',
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );
    }) as typeof fetch;

    vi.spyOn(
      DefaultUserDelegatedOAuthTokenResolver.prototype,
      'ResolveTokenForCommunicationProvider',
    ).mockResolvedValue({
      ConnectedAccountID: CONNECTED_ACCOUNT_ID,
      AccessToken: 'graph-token',
      ExpiresAt: new Date(Date.now() + 3_600_000),
      Provider: 'Microsoft Graph',
    } as never);

    const provider = createMockProvider([]);
    const deps = createDeps('OutlookGraph');

    // Transient 503 MUST return Cacheable: false and NOT poison cache.
    const transientRes = await ResolveInboxPersonProfile(
      provider,
      USER_A,
      { Email: 'elena@acme.example', AccountID: ACCOUNT_ID },
      deps,
    );
    expect(transientRes.Success).toBe(true);
    expect(transientRes.Cacheable).toBe(false);
    expect(transientRes.Profile.ProviderEnriched).toBe(false);

    // Next call recovers immediately and IS cached.
    const recoveredRes = await ResolveInboxPersonProfile(
      provider,
      USER_A,
      { Email: 'elena@acme.example', AccountID: ACCOUNT_ID },
      deps,
    );
    expect(recoveredRes.Cached).toBe(false);
    expect(recoveredRes.Cacheable).toBe(true);
    expect(recoveredRes.Profile.JobTitle).toBe('Principal Engineer');

    // Also populate USER_B's cache.
    const resB = await ResolveInboxPersonProfile(
      provider,
      USER_B,
      { Email: 'elena@acme.example', AccountID: ACCOUNT_ID },
      deps,
    );
    expect(resB.Cached).toBe(false);

    // Per-user invalidation evicts ONLY USER_A; USER_B remains cached!
    ClearInboxPersonProfileCache(USER_A.ID);
    const resBAfter = await ResolveInboxPersonProfile(
      provider,
      USER_B,
      { Email: 'elena@acme.example', AccountID: ACCOUNT_ID },
      deps,
    );
    expect(resBAfter.Cached).toBe(true);

    const resAAfter = await ResolveInboxPersonProfile(
      provider,
      USER_A,
      { Email: 'elena@acme.example', AccountID: ACCOUNT_ID },
      deps,
    );
    expect(resAAfter.Cached).toBe(false);

    // BypassCache forces fresh fetch even when cached.
    const bypassed = await ResolveInboxPersonProfile(
      provider,
      USER_B,
      { Email: 'elena@acme.example', AccountID: ACCOUNT_ID, BypassCache: true },
      deps,
    );
    expect(bypassed.Cached).toBe(false);
  });

  it('rejects ambiguous duplicate Google People display-name matches and handles denied DisplayField gracefully', async () => {
    globalThis.fetch = vi.fn(async () =>
      new Response(
        JSON.stringify({
          people: [
            {
              names: [{ displayName: 'Alex Kim' }],
              emailAddresses: [{ value: 'alex.1@acme.example' }],
              phoneNumbers: [{ value: '+1 555-0001' }],
            },
            {
              names: [{ displayName: 'Alex Kim' }],
              emailAddresses: [{ value: 'alex.2@acme.example' }],
              phoneNumbers: [{ value: '+1 555-0002' }],
            },
          ],
        }),
        { status: 200 },
      ),
    ) as typeof fetch;

    vi.spyOn(
      DefaultUserDelegatedOAuthTokenResolver.prototype,
      'ResolveTokenForCommunicationProvider',
    ).mockResolvedValue({
      ConnectedAccountID: CONNECTED_ACCOUNT_ID,
      AccessToken: 'google-token',
      ExpiresAt: new Date(Date.now() + 3_600_000),
      Provider: 'Gmail',
    } as never);

    // Duplicate display-name without email MUST NOT attach either phone/email.
    const dupRes = await ResolveInboxPersonProfile(
      createMockProvider([]),
      USER_A,
      { DisplayName: 'Alex Kim', AccountID: ACCOUNT_ID },
      createDeps('Gmail'),
    );
    expect(dupRes.Success).toBe(true);
    expect(dupRes.Profile.ProviderEnriched).toBe(false);
    expect(dupRes.Profile.BusinessPhones).toEqual([]);

    // Entity where DisplayField ('FullName') is denied for USER_B: must NOT leak FullName and must fall back safely.
    const restrictedProvider = createMockProvider([
      {
        ID: 'ent-secret-names',
        Name: 'Patient Contacts',
        DeniedReadFieldsByUser: (u) =>
          u.ID === USER_B.ID ? new Set(['fullname', 'notes']) : new Set<string>(),
        Fields: [
          { Name: 'ID', IsPrimaryKey: true },
          { Name: 'FullName', IsNameField: true, DefaultInView: true },
          { Name: 'Email', ExtendedType: 'Email', DefaultInView: true },
          { Name: 'Notes', DefaultInView: true },
        ],
        Rows: [
          {
            ID: 'pat-99',
            FullName: 'CONFIDENTIAL-NAME-99',
            Email: 'patient@clinic.example',
            Notes: 'CONFIDENTIAL-DIAGNOSIS',
          },
        ],
      },
    ]);

    const flsRes = await ResolveInboxPersonProfile(
      restrictedProvider,
      USER_B,
      { Email: 'patient@clinic.example' },
      createDeps('OutlookGraph'),
    );
    expect(flsRes.Success).toBe(true);
    expect(JSON.stringify(flsRes)).not.toContain('CONFIDENTIAL-NAME-99');
    expect(JSON.stringify(flsRes)).not.toContain('CONFIDENTIAL-DIAGNOSIS');
    expect(flsRes.Profile.LinkedRecords).toHaveLength(1);
    expect(flsRes.Profile.LinkedRecords[0]!.DisplayName).toBe('patient@clinic.example');
  });

  it('prevents stale in-flight lookups from repopulating cache after revocation, refuses to cache partial Google 503s, and drops oversized avatars', async () => {
    let releaseFirst!: () => void;
    let callNum = 0;
    globalThis.fetch = vi.fn(async () => {
      const current = ++callNum;
      if (current === 1) {
        await new Promise<void>((r) => {
          releaseFirst = r;
        });
        return new Response(
          JSON.stringify({ displayName: 'Elena Stale', jobTitle: 'Old Title', mail: 'elena@acme.example' }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({ displayName: 'Elena Fresh', jobTitle: 'New Title', mail: 'elena@acme.example' }),
        { status: 200 },
      );
    }) as typeof fetch;

    vi.spyOn(
      DefaultUserDelegatedOAuthTokenResolver.prototype,
      'ResolveTokenForCommunicationProvider',
    ).mockResolvedValue({
      ConnectedAccountID: CONNECTED_ACCOUNT_ID,
      AccessToken: 'graph-token',
      ExpiresAt: new Date(Date.now() + 3_600_000),
      Provider: 'Microsoft Graph',
    } as never);

    const oversizedAvatar = `data:image/jpeg;base64,${'A'.repeat(55_000)}`;
    const deps = createDeps('OutlookGraph', oversizedAvatar);
    const provider = createMockProvider([]);

    const firstPromise = ResolveInboxPersonProfile(
      provider,
      USER_A,
      { Email: 'elena@acme.example', AccountID: ACCOUNT_ID },
      deps,
    );
    // Allow first lookup to enter fetch before revoking.
    await new Promise((r) => setTimeout(r, 10));
    ClearInboxPersonProfileCache(USER_A.ID);

    // Second request started after revocation MUST NOT join the stale in-flight promise!
    const secondRes = await ResolveInboxPersonProfile(
      provider,
      USER_A,
      { Email: 'elena@acme.example', AccountID: ACCOUNT_ID },
      deps,
    );
    expect(secondRes.Profile.JobTitle).toBe('New Title');
    // Oversized >50KB avatar data URI must be dropped rather than truncated!
    expect(secondRes.Profile.AvatarDataUrl).toBeNull();

    // Now release the stale first request — it MUST NOT overwrite the fresh cache!
    releaseFirst();
    const firstRes = await firstPromise;
    expect(firstRes.Cacheable).toBe(false);

    const cachedCheck = await ResolveInboxPersonProfile(
      provider,
      USER_A,
      { Email: 'elena@acme.example', AccountID: ACCOUNT_ID },
      deps,
    );
    expect(cachedCheck.Cached).toBe(true);
    expect(cachedCheck.Profile.JobTitle).toBe('New Title');

    // Google partial transient failure: directory 503 + contacts empty 200 -> Cacheable: false!
    ClearInboxPersonProfileCache();
    globalThis.fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes('searchDirectoryPeople')) {
        return new Response('Service Unavailable', { status: 503 });
      }
      return new Response(JSON.stringify({ results: [] }), { status: 200 });
    }) as typeof fetch;

    const googlePartial = await ResolveInboxPersonProfile(
      provider,
      USER_A,
      { Email: 'ghost@acme.example', AccountID: ACCOUNT_ID },
      createDeps('Gmail'),
    );
    expect(googlePartial.Cacheable).toBe(false);
  });
});
