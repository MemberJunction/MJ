/**
 * Transactions opened outside a GraphQL request run on their OWN provider, never the shared
 * `Metadata.Provider`.
 *
 * A provider's ambient transaction is per INSTANCE, and the global provider is shared by every
 * request, scheduled job and background service. A transaction opened there nests into any other
 * caller's, and while it is open every global-provider write from anywhere lands inside it. One left
 * open swallows them all until the process restarts (MJ#2140). These tests pin the two call sites
 * that used to open their transaction on the global provider: magic-link redemption and
 * SyncData's delete-with-filter. New-user creation is pinned in newUsers.test.ts.
 *
 * Magic-link redemption (MJ-132) opens ONE transaction on an isolated provider in `RedeemInvite`
 * and runs provisioning and the invite consume inside it; `createScopedUser` writes through the
 * provider it is handed and opens no transaction of its own. The full transaction behaviour
 * (consume last, rollback on every failure, depth 0 before the audit write) is pinned in
 * magicLinkService.provisionFindsUser.test.ts. Redemption releases its isolated provider last, on
 * every path, after the transaction has ended.
 */
import 'reflect-metadata';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.mock('@memberjunction/generic-database-provider', () => {
  const users: object[] = [];
  return {
    UserCache: { Instance: { Users: users, FindUser: async (): Promise<undefined> => undefined, AddOrUpdateUser: (user: object) => users.push(user) } },
  };
});
vi.mock('@memberjunction/communication-engine', () => ({
  CommunicationEngine: { Instance: {} },
}));
vi.mock('@memberjunction/communication-types', () => ({
  Message: class {},
}));
vi.mock('../config.js', () => ({
  configInfo: {},
}));

const factory = vi.hoisted(() => ({ create: vi.fn() }));
vi.mock('../isolatedProvider.js', () => ({ CreateIsolatedProvider: factory.create }));

import { Metadata, RunView, type DatabaseProviderBase, type IMetadataProvider, type RoleInfo, type UserInfo } from '@memberjunction/core';
import type { MJMagicLinkInviteEntity } from '@memberjunction/core-entities';
import type { MagicLinkConfig } from '../config.js';
import { MagicLinkService } from '../auth/magicLink/MagicLinkService.js';
import { MagicLinkKeyManager } from '../auth/magicLink/MagicLinkKeys.js';
import { MAGIC_LINK_TOKEN_PREFIX } from '../auth/magicLink/magicLinkCore.js';
import { SyncDataResolver, type ActionItemOutputType } from '../resolvers/SyncDataResolver.js';

/** A provider that records every call made on it. */
function recordingProvider(calls: string[], saveSucceeds = true) {
  return {
    TransactionDepth: 0,
    PlatformKey: 'sqlserver',
    MJCoreSchemaName: '__mj',
    Roles: [{ ID: 'role-1', Name: 'External Guest' }],
    Applications: [],
    Dialect: { ProcedureCallSyntax: (s: string, n: string, p: string[]): string => `EXEC [${s}].[${n}] ${p.join(', ')}` },
    BuildParameterPlaceholder: (i: number): string => `@p${i}`,
    ExecuteSQL: vi.fn(async (): Promise<Array<{ ID: string }>> => {
      calls.push('ExecuteSQL');
      return [{ ID: 'invite-1' }];
    }),
    BeginTransaction: vi.fn(async () => { calls.push('BeginTransaction'); }),
    CommitTransaction: vi.fn(async () => { calls.push('CommitTransaction'); }),
    RollbackTransaction: vi.fn(async () => { calls.push('RollbackTransaction'); }),
    ResetTransactionState: vi.fn(async () => { calls.push('ResetTransactionState'); }),
    ReleaseIndependentInstance: vi.fn(async () => { calls.push('ReleaseIndependentInstance'); }),
    GetEntityObject: vi.fn(async (entityName: string) => {
      calls.push(`GetEntityObject:${entityName}`);
      const entity: Record<string, unknown> = {
        NewRecord: () => { entity.ID = `id-${entityName}`; },
        Save: async () => saveSucceeds,
        GetAll: () => ({ ID: entity.ID }),
        LatestResult: { CompleteMessage: 'save failed' },
      };
      return entity;
    }),
  };
}

let globalCalls: string[];
let isolatedCalls: string[];

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
  globalCalls = [];
  isolatedCalls = [];
  Metadata.Provider = recordingProvider(globalCalls) as unknown as IMetadataProvider;
});

afterEach(() => {
  Metadata.Provider = null as unknown as IMetadataProvider;
  vi.restoreAllMocks();
  factory.create.mockReset();
});

describe('MagicLinkService.createScopedUser', () => {
  const invite = { Email: 'guest@example.com', RoleID: 'role-1', ApplicationID: 'app-1' } as unknown as MJMagicLinkInviteEntity;
  const role = { ID: 'role-1', Name: 'External Guest' } as RoleInfo;
  const contextUser = { ID: 'ctx-user' } as UserInfo;
  const provision = (provider: DatabaseProviderBase) =>
    new MagicLinkService('https://mj.example.com', {} as MagicLinkConfig)['createScopedUser'](invite, role, contextUser, provider);

  it('writes through the provider it is handed and opens no transaction of its own', async () => {
    const provider = recordingProvider(isolatedCalls);

    expect((await provision(provider as unknown as DatabaseProviderBase)).success).toBe(true);
    expect(isolatedCalls).toEqual([
      'GetEntityObject:MJ: Users',
      'GetEntityObject:MJ: User Roles',
      'GetEntityObject:MJ: User Applications',
    ]);
    expect(globalCalls).toEqual([]);
    expect(factory.create).not.toHaveBeenCalled();
  });

  it('a failed save returns failure and leaves the transaction for the caller to settle', async () => {
    const provider = recordingProvider(isolatedCalls, false);

    expect((await provision(provider as unknown as DatabaseProviderBase)).success).toBe(false);
    expect(isolatedCalls).toEqual(['GetEntityObject:MJ: Users']);
    expect(globalCalls).toEqual([]);
  });
});

describe('MagicLinkService.RedeemInvite', () => {
  it('opens its transaction only on the provider CreateIsolatedProvider returned, and provisions on that same instance', async () => {
    const iso = recordingProvider(isolatedCalls);
    factory.create.mockResolvedValue(iso);
    const service = new MagicLinkService('https://mj.example.com', { audience: 'mj-magic-link', sessionTokenTtlHours: 8 } as MagicLinkConfig);
    const invite = {
      ID: 'invite-1', Status: 'Active', UseCount: 0, MaxUses: 1, ExpiresAt: new Date(Date.now() + 3_600_000),
      RoleID: 'role-1', ApplicationID: 'app-1', CreatedByUserID: 'inviter-1', Email: 'guest@example.com', IdentityMode: 'email',
    };
    vi.spyOn(RunView.prototype, 'RunView').mockResolvedValue({ Success: true, Results: [invite] } as Awaited<ReturnType<RunView['RunView']>>);
    vi.spyOn(service as unknown as { resolveProvisioningContextUser: () => UserInfo }, 'resolveProvisioningContextUser').mockReturnValue({ ID: 'ctx-user' } as UserInfo);
    vi.spyOn(service as unknown as { isInviterActive: () => boolean }, 'isInviterActive').mockReturnValue(true);
    vi.spyOn(service as unknown as { recordRedemption: () => Promise<void> }, 'recordRedemption').mockResolvedValue(undefined);
    vi.spyOn(service as unknown as { ensureAppAccess: () => Promise<void> }, 'ensureAppAccess').mockResolvedValue(undefined);
    const createScopedUser = vi.spyOn(service as unknown as { createScopedUser: (invite: MJMagicLinkInviteEntity, role: RoleInfo, contextUser: UserInfo, provider: DatabaseProviderBase) => Promise<{ success: boolean }> }, 'createScopedUser');
    vi.spyOn(MagicLinkKeyManager.Instance, 'Sign').mockReturnValue('signed');

    const result = await service.RedeemInvite(MAGIC_LINK_TOKEN_PREFIX + 'x');

    expect(result).toEqual(expect.objectContaining({ success: true }));
    expect(factory.create).toHaveBeenCalledTimes(1);
    expect(createScopedUser).toHaveBeenCalledTimes(1);
    expect(createScopedUser.mock.calls[0][3]).toBe(iso);
    expect(isolatedCalls).toEqual([
      'BeginTransaction',
      'GetEntityObject:MJ: Users',
      'GetEntityObject:MJ: User Roles',
      'GetEntityObject:MJ: User Applications',
      'ExecuteSQL',
      'CommitTransaction',
      'ReleaseIndependentInstance',
    ]);
    expect(globalCalls.filter((c) => c.endsWith('Transaction'))).toEqual([]);
  });
});

describe('SyncDataResolver.SyncSingleItemDeleteWithFilter', () => {
  const user = { ID: 'system' } as UserInfo;

  /** Rows the filtered view returns; each records its Delete on the shared call log. */
  function stubView(rows: number, deleteSucceeds = true) {
    const fromProvider = vi.spyOn(RunView, 'FromMetadataProvider').mockImplementation(
      () =>
        ({
          RunView: async () => ({
            Success: true,
            Results: Array.from({ length: rows }, (_, i) => ({
              Delete: async () => { isolatedCalls.push(`Delete:${i}`); return deleteSucceeds; },
              LatestResult: { CompleteMessage: 'delete failed' },
            })),
          }),
        }) as unknown as RunView,
    );
    return fromProvider;
  }

  const deleteWithFilter = (providerOverride?: IMetadataProvider) => {
    const result = { Success: false } as ActionItemOutputType;
    const resolver = new SyncDataResolver() as unknown as {
      SyncSingleItemDeleteWithFilter: (...args: unknown[]) => Promise<void>;
    };
    return resolver
      .SyncSingleItemDeleteWithFilter('MJ: Things', "Name = 'x'", result, user, {}, providerOverride)
      .then(() => result);
  };

  it('with no request provider, loads AND deletes on its own provider inside one transaction', async () => {
    const isolated = recordingProvider(isolatedCalls);
    factory.create.mockResolvedValue(isolated);
    const fromProvider = stubView(2);

    const result = await deleteWithFilter();

    expect(result.Success).toBe(true);
    expect(fromProvider).toHaveBeenCalledWith(isolated);
    expect(isolatedCalls).toEqual(['BeginTransaction', 'Delete:0', 'Delete:1', 'CommitTransaction']);
    expect(globalCalls).toEqual([]);
  });

  it('with a request provider, uses it for both the read and the transaction', async () => {
    const requestProvider = recordingProvider(isolatedCalls);
    const fromProvider = stubView(1);

    const result = await deleteWithFilter(requestProvider as unknown as IMetadataProvider);

    expect(result.Success).toBe(true);
    expect(factory.create).not.toHaveBeenCalled();
    expect(fromProvider).toHaveBeenCalledWith(requestProvider);
    expect(isolatedCalls).toEqual(['BeginTransaction', 'Delete:0', 'CommitTransaction']);
    expect(globalCalls).toEqual([]);
  });

  it('rolls back on the same provider when a delete fails', async () => {
    factory.create.mockResolvedValue(recordingProvider(isolatedCalls));
    stubView(2, false);

    const result = await deleteWithFilter();

    expect(result.Success).toBe(false);
    expect(isolatedCalls).toEqual(['BeginTransaction', 'Delete:0', 'RollbackTransaction']);
    expect(globalCalls).toEqual([]);
  });
});
