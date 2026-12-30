/**
 * End-to-end mint-then-stream tests for anonymous magic-link guests and `MagicLinkScope`-confined
 * sessions across `BuildMagicLinkSessionUser` → `FileResolver.CreateMediaAccessToken` →
 * `GET /media/:fileId` (`defaultCheckMediaFilePermission` + `MediaPermissionCache`).
 *
 * Specifically guards against F-1: `GetUserByID` returns the role-less shared Anonymous principal
 * from `UserCache`; the signed media token MUST carry the session's synthesized roles and scope so
 * `/media/:fileId` reconstructs the same effective principal on initial and 60s re-checks while
 * isolating permission-cache entries between distinct guests sharing one user ID.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import express from 'express';
import http from 'node:http';
import { once } from 'node:events';
import { buffer } from 'node:stream/consumers';
import type { AddressInfo } from 'node:net';
import type jwt from 'jsonwebtoken';
import { SHARED_ANONYMOUS_USER_ID, UserInfo, type IMetadataProvider } from '@memberjunction/core';
import { UUIDsEqual } from '@memberjunction/global';

const ANON_USER_ID = SHARED_ANONYMOUS_USER_ID;
const NAMED_USER_ID = '11111111-1111-4111-8111-111111111111';
const GUEST_ROLE_ID = '44444444-4444-4444-8444-444444444401';
const OTHER_GUEST_ROLE_ID = '44444444-4444-4444-8444-444444444402';
const NAMED_UI_ROLE_ID = '44444444-4444-4444-8444-444444444403';
const FILE_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
const PROVIDER_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1';
const ARTIFACT_SCOPE_A = 'cccccccc-cccc-4ccc-8ccc-ccccccccccc1';
const ARTIFACT_SCOPE_B = 'cccccccc-cccc-4ccc-8ccc-ccccccccccc2';

const state = vi.hoisted(() => ({
  roles: [] as Array<{ ID: string; Name: string }>,
  guestRoleCanReadFiles: true,
  allowedScopeResourceId: '' as string,
  requireScopeForNamedUser: false,
  namedUserActive: true,
  cachedUsers: new Map<string, UserInfo>(),
  observedCheckUsers: [] as UserInfo[],
  fileLoadCalls: 0,
  driver: {
    SupportsStreaming: false,
    GetObject: vi.fn(async () => Buffer.from('icf-media-payload-0123456789')),
    GetObjectStream: vi.fn(),
  },
}));

function evaluateFileReadForUser(user: UserInfo | undefined): boolean {
  state.fileLoadCalls++;
  if (!user || user.IsActive === false) {
    return false;
  }
  state.observedCheckUsers.push(user);

  const userRoles = user.UserRoles ?? [];
  if (userRoles.length === 0) {
    // Mirrors MJ: Files Read permission check: a role-less principal (such as the shared Anonymous
    // DB row without synthesized roles) cannot read MJ: Files.
    throw new Error('User does not have Read permission on MJ: Files');
  }

  const hasGuestMediaRole = userRoles.some((r) => UUIDsEqual(r.RoleID, GUEST_ROLE_ID));
  const hasNamedUiRole = userRoles.some((r) => UUIDsEqual(r.RoleID, NAMED_UI_ROLE_ID));

  if (user.IsMagicLinkAnonymous) {
    if (!hasGuestMediaRole || !state.guestRoleCanReadFiles) {
      throw new Error('Anonymous guest role does not have Read permission on MJ: Files');
    }
    // Enforce MagicLinkScope RLS parity on the anonymous guest session.
    return Boolean(
      user.MagicLinkScope?.ResourceID &&
        UUIDsEqual(user.MagicLinkScope.ResourceID, state.allowedScopeResourceId)
    );
  }

  if (!hasNamedUiRole) {
    throw new Error('User role does not have Read permission on MJ: Files');
  }
  if (state.requireScopeForNamedUser) {
    return Boolean(
      user.MagicLinkScope?.ResourceID &&
        UUIDsEqual(user.MagicLinkScope.ResourceID, state.allowedScopeResourceId)
    );
  }
  return true;
}

function makeMockProvider(): IMetadataProvider {
  return {
    Roles: state.roles,
    GetEntityObject: async (_entityName: string, contextUser?: UserInfo) => ({
      Load: async (id: string) => {
        if (id !== FILE_A) return false;
        return evaluateFileReadForUser(contextUser);
      },
      ID: FILE_A,
      ProviderID: PROVIDER_ID,
      ProviderKey: 'media/icf-briefing.mp4',
      Name: 'icf-briefing.mp4',
      ContentType: 'video/mp4',
    }),
  } as unknown as IMetadataProvider;
}

vi.mock('@memberjunction/core', async () => {
  const actual = await vi.importActual<typeof import('@memberjunction/core')>('@memberjunction/core');
  const mockProvider = {
    get Roles() {
      return state.roles;
    },
    GetEntityObject: async (_entityName: string, contextUser?: UserInfo) => ({
      Load: async (id: string) => {
        if (id !== FILE_A) return false;
        if (contextUser && contextUser.ID === 'sys') {
          return true;
        }
        return evaluateFileReadForUser(contextUser);
      },
      ID: FILE_A,
      ProviderID: PROVIDER_ID,
      ProviderKey: 'media/icf-briefing.mp4',
      Name: 'icf-briefing.mp4',
      ContentType: 'video/mp4',
    }),
  };

  class MockMetadata {
    public static get Provider() {
      return mockProvider;
    }
    public get Roles() {
      return state.roles;
    }
    public async GetEntityObject(entityName: string, contextUser?: UserInfo) {
      return mockProvider.GetEntityObject(entityName, contextUser);
    }
  }

  return {
    ...actual,
    LogError: vi.fn(),
    LogStatus: vi.fn(),
    Metadata: MockMetadata,
  };
});

vi.mock('@memberjunction/storage', () => ({
  FileStorageEngine: {
    Instance: {
      Config: vi.fn(),
      GetAccountsByProviderID: () => [{ ID: 'account-1' }],
      GetDriver: async () => state.driver,
      ResolveFileObject: vi.fn(async (_loc: unknown, user: UserInfo) => {
        // StorageAccessEvaluator requires hydrated UserRoles (throws/refuses if empty or denied role).
        if (!Array.isArray(user?.UserRoles) || user.UserRoles.length === 0) {
          throw new Error('Storage access denied: principal has no roles');
        }
        return { Driver: state.driver, ObjectKey: 'media/icf-briefing.mp4' };
      }),
    },
  },
  StorageAccessEvaluator: {
    Instance: {
      AssertTrackedObjectsReadable: vi.fn(async () => undefined),
    },
  },
  StorageObjectKeyOf: (f: { ProviderKey?: string | null; Name: string }) => f.ProviderKey || f.Name,
}));

vi.mock('@memberjunction/server', () => {
  const noopDecorator = () => () => undefined;
  return {
    Arg: noopDecorator,
    Ctx: noopDecorator,
    Field: noopDecorator,
    FieldResolver: noopDecorator,
    InputType: noopDecorator,
    Mutation: noopDecorator,
    ObjectType: noopDecorator,
    PubSub: noopDecorator,
    Query: noopDecorator,
    Resolver: noopDecorator,
    Root: noopDecorator,
    Int: {},
    Float: {},
    DeleteOptionsInput: class {},
  };
});

vi.mock('../apiRoot.js', () => ({
  ApiRoute: (p: string) => `http://127.0.0.1:4000${p}`,
}));

vi.mock('../generated/generated.js', () => ({
  CreateMJFileInput: class {},
  UpdateMJFileInput: class {},
  MJFile_: class {},
  MJFileResolver: class {
    protected GetUserFromPayload(userPayload: { userRecord?: UserInfo } | undefined) {
      return userPayload?.userRecord;
    }
  },
}));
vi.mock('@memberjunction/ai-agents', () => ({ readRealtimeRecordingFile: vi.fn() }));
vi.mock('@memberjunction/graphql-dataprovider', () => ({ FieldMapper: class { MapFields(o: object) { return o; } } }));
vi.mock('../config.js', () => ({
  userEmailMap: {},
  apiKey: 'test-api-key',
  mj_core_schema: '__mj',
  configInfo: { publicUrl: 'http://127.0.0.1:4000' },
}));
vi.mock('../util.js', () => ({
  GetReadOnlyDataSource: vi.fn(),
  GetReadWriteDataSource: vi.fn(),
  GetReadOnlyProvider: () => makeMockProvider(),
}));
vi.mock('../auth/index.js', () => ({
  GetSigningKeys: vi.fn(),
  GetSystemUser: vi.fn(async () => ({ ID: 'sys', IsActive: true, UserRoles: [] })),
  GetUserByID: vi.fn(async (id: string) => state.cachedUsers.get(id.toLowerCase())),
  GetValidationOptions: vi.fn(),
  VerifyUserRecord: vi.fn(),
  ExtractUserInfoFromPayload: vi.fn(),
}));

import { BuildMagicLinkSessionUser } from '../context.js';
import { MAGIC_LINK_PROVIDER_NAME } from '../auth/magicLink/magicLinkIssuerState.js';
import { FileResolver } from '../resolvers/FileResolver.js';
import { CreateMediaStreamRouter, MEDIA_PERMISSION_CACHE_TTL_MS } from '../rest/MediaStreamHandler.js';
import type { AppContext } from '../types.js';

const MAGIC_LINK_ISSUER = 'http://127.0.0.1:4000';

function makeAppContext(user: UserInfo): AppContext {
  return {
    providers: [{ provider: makeMockProvider(), type: 'Read-Write' }],
    userPayload: { userRecord: user },
  } as unknown as AppContext;
}

describe('Mint-then-stream media authorization for magic-link anonymous & scoped sessions (F-1)', () => {
  let server: http.Server | undefined;
  let port = 0;
  let nowMs = 1_000_000;
  const resolver = new FileResolver();

  async function startRouter(): Promise<void> {
    const app = express();
    app.use('/media', CreateMediaStreamRouter({ Now: () => nowMs }));
    server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    port = (server.address() as AddressInfo).port;
  }

  async function getMedia(fileId: string, token: string, range = 'bytes=0-8'): Promise<{
    status: number;
    body: Buffer;
  }> {
    const res = await new Promise<http.IncomingMessage>((resolve, reject) => {
      http
        .get({ host: '127.0.0.1', port, path: `/media/${fileId}?token=${encodeURIComponent(token)}`, headers: { Range: range } })
        .once('response', resolve)
        .once('error', reject);
    });
    const body = await buffer(res);
    return { status: res.statusCode ?? 0, body };
  }

  beforeEach(() => {
    nowMs = 1_000_000;
    state.roles = [
      { ID: GUEST_ROLE_ID, Name: 'Guest Media Reader' },
      { ID: OTHER_GUEST_ROLE_ID, Name: 'Guest No Media' },
      { ID: NAMED_UI_ROLE_ID, Name: 'UI' },
    ];
    state.guestRoleCanReadFiles = true;
    state.allowedScopeResourceId = ARTIFACT_SCOPE_A;
    state.requireScopeForNamedUser = false;
    state.namedUserActive = true;
    state.observedCheckUsers = [];
    state.fileLoadCalls = 0;
    state.cachedUsers.clear();

    // Shared Anonymous DB row has NO DB roles, matching UserCache in production!
    const sharedAnonDbUser = new UserInfo(null, {
      ID: ANON_USER_ID,
      Name: 'Anonymous',
      Email: 'anonymous@magic-link.local',
      IsActive: true,
      Type: 'User',
      UserRoles: [],
    });
    const namedDbUser = new UserInfo(null, {
      ID: NAMED_USER_ID,
      Name: 'Claire Dubois',
      Email: 'claire.dubois@icf.example',
      IsActive: true,
      Type: 'User',
      UserRoles: [{ UserID: NAMED_USER_ID, RoleID: NAMED_UI_ROLE_ID, Role: 'UI' }],
    });
    state.cachedUsers.set(ANON_USER_ID.toLowerCase(), sharedAnonDbUser);
    state.cachedUsers.set(NAMED_USER_ID.toLowerCase(), namedDbUser);
  });

  afterEach(async () => {
    if (server) {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server!.close(() => resolve()));
      server = undefined;
    }
  });

  it('mints via FileResolver.CreateMediaAccessToken and streams 206 for an anonymous magic-link guest even though UserCache holds a role-less Anonymous principal', async () => {
    await startRouter();

    const sharedAnonDbUser = state.cachedUsers.get(ANON_USER_ID.toLowerCase())!;
    const guestAPayload: jwt.JwtPayload = {
      iss: MAGIC_LINK_ISSUER,
      mj_magic_link: true,
      mj_anon: true,
      mj_sid: 'sid-guest-alpha',
      mj_role: 'Guest Media Reader',
      mj_scopes: [
        {
          inviteId: 'inv-alpha',
          appId: 'app-media',
          role: 'Guest Media Reader',
          resourceType: 'Artifact',
          resourceId: ARTIFACT_SCOPE_A,
        },
      ],
    };
    const guestA = BuildMagicLinkSessionUser(sharedAnonDbUser, guestAPayload, MAGIC_LINK_PROVIDER_NAME, MAGIC_LINK_ISSUER);
    expect(guestA.IsMagicLinkAnonymous).toBe(true);
    expect(guestA.UserRoles).toHaveLength(1);
    // Verify the cached DB principal itself remains untouched & role-less
    expect(sharedAnonDbUser.UserRoles).toHaveLength(0);

    // 1. Mint token through FileResolver.CreateMediaAccessToken
    const mintedA = await resolver.CreateMediaAccessToken(FILE_A, makeAppContext(guestA));
    expect(mintedA.Success).toBe(true);
    expect(mintedA.Token).toBeTruthy();

    // 2. Stream via GET /media/:fileId using REAL defaultCheckMediaFilePermission
    const streamA1 = await getMedia(FILE_A, mintedA.Token!);
    expect(streamA1.status).toBe(206);
    expect(streamA1.body.toString()).toBe('icf-media');

    // Confirm the reconstructed principal carried synthesized role + MagicLinkScope + IsMagicLinkAnonymous
    const lastReconstructed = state.observedCheckUsers[state.observedCheckUsers.length - 1];
    expect(lastReconstructed.IsMagicLinkAnonymous).toBe(true);
    expect(lastReconstructed.AnonymousVisitorID).toBe('sid-guest-alpha');
    expect(lastReconstructed.MagicLinkScope?.ResourceID).toBe(ARTIFACT_SCOPE_A);
    expect(lastReconstructed.UserRoles.some((r) => UUIDsEqual(r.RoleID, GUEST_ROLE_ID))).toBe(true);
    // Cached Anonymous DB row must NEVER have been mutated
    expect(sharedAnonDbUser.UserRoles).toHaveLength(0);
    expect(sharedAnonDbUser.MagicLinkScope).toBeUndefined();

    // 3. A second anonymous guest sharing the SAME Anonymous userId with a different scope MUST NOT
    //    share Guest A's cached allow decision!
    const guestBPayload: jwt.JwtPayload = {
      iss: MAGIC_LINK_ISSUER,
      mj_magic_link: true,
      mj_anon: true,
      mj_sid: 'sid-guest-beta',
      mj_role: 'Guest Media Reader',
      mj_scopes: [
        {
          inviteId: 'inv-beta',
          appId: 'app-media',
          role: 'Guest Media Reader',
          resourceType: 'Artifact',
          resourceId: ARTIFACT_SCOPE_B,
        },
      ],
    };
    const guestB = BuildMagicLinkSessionUser(sharedAnonDbUser, guestBPayload, MAGIC_LINK_PROVIDER_NAME, MAGIC_LINK_ISSUER);
    // Even if Guest B temporarily held a token minted when scope B was readable, once scope B is not allowed
    // on FILE_A, Guest B must NOT inherit Guest A's cached 206 allow entry!
    state.allowedScopeResourceId = ARTIFACT_SCOPE_B;
    const mintedB = await resolver.CreateMediaAccessToken(FILE_A, makeAppContext(guestB));
    expect(mintedB.Success).toBe(true);
    state.allowedScopeResourceId = ARTIFACT_SCOPE_A; // Scope B no longer grants FILE_A

    const streamB = await getMedia(FILE_A, mintedB.Token!);
    expect(streamB.status).toBe(403);
    expect(streamB.body.length).toBe(0);

    // 4. Revoking the guest role's MJ: Files read permission halts Guest A after the 60s cache TTL
    state.guestRoleCanReadFiles = false;
    // Still within 60s TTL → hits Guest A's cached entry
    nowMs += 30_000;
    const streamAWithinTtl = await getMedia(FILE_A, mintedA.Token!);
    expect(streamAWithinTtl.status).toBe(206);

    // Past 60s TTL → re-check runs, observes guest role permission revocation → 403
    nowMs += MEDIA_PERMISSION_CACHE_TTL_MS;
    const streamAAfterRevocation = await getMedia(FILE_A, mintedA.Token!);
    expect(streamAAfterRevocation.status).toBe(403);
  });

  it('preserves MagicLinkScope for named users, isolates cache across scopes, and respects live DB deactivation after 60s', async () => {
    await startRouter();
    state.requireScopeForNamedUser = true;

    const namedDbUser = state.cachedUsers.get(NAMED_USER_ID.toLowerCase())!;
    const scopedUserA = BuildMagicLinkSessionUser(namedDbUser, {
      iss: MAGIC_LINK_ISSUER,
      mj_magic_link: true,
      mj_scopes: [
        {
          inviteId: 'inv-named-a',
          appId: 'app-media',
          role: 'UI',
          resourceType: 'Artifact',
          resourceId: ARTIFACT_SCOPE_A,
        },
      ],
    }, MAGIC_LINK_PROVIDER_NAME, MAGIC_LINK_ISSUER);

    const mintedA = await resolver.CreateMediaAccessToken(FILE_A, makeAppContext(scopedUserA));
    expect(mintedA.Success).toBe(true);

    const okRes = await getMedia(FILE_A, mintedA.Token!);
    expect(okRes.status).toBe(206);
    expect(okRes.body.toString()).toBe('icf-media');

    // Second scoped session for the SAME named user with a different MagicLinkScope must NOT hit A's cache
    const scopedUserB = BuildMagicLinkSessionUser(namedDbUser, {
      iss: MAGIC_LINK_ISSUER,
      mj_magic_link: true,
      mj_scopes: [
        {
          inviteId: 'inv-named-b',
          appId: 'app-media',
          role: 'UI',
          resourceType: 'Artifact',
          resourceId: ARTIFACT_SCOPE_B,
        },
      ],
    }, MAGIC_LINK_PROVIDER_NAME, MAGIC_LINK_ISSUER);
    state.allowedScopeResourceId = ARTIFACT_SCOPE_B;
    const mintedB = await resolver.CreateMediaAccessToken(FILE_A, makeAppContext(scopedUserB));
    expect(mintedB.Success).toBe(true);
    state.allowedScopeResourceId = ARTIFACT_SCOPE_A;

    expect((await getMedia(FILE_A, mintedB.Token!)).status).toBe(403);

    // Deactivating the named user in DB halts access once 60s TTL expires
    namedDbUser.IsActive = false;
    nowMs += MEDIA_PERMISSION_CACHE_TTL_MS;
    expect((await getMedia(FILE_A, mintedA.Token!)).status).toBe(403);
  });
});
