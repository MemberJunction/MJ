/**
 * Record dependency and merge resolvers: the caller is passed to the provider, and
 * scope-limited sessions are refused before a provider is used.
 */
import 'reflect-metadata';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { UserInfo } from '@memberjunction/core';

const readOnlyProvider = {
  GetRecordDependencies: vi.fn(async () => []),
  GetEntityDependencies: vi.fn(async () => []),
};
const readWriteProvider = {
  MergeRecords: vi.fn(async () => ({ Success: true })),
};

vi.mock('../util.js', () => ({
  GetReadOnlyProvider: vi.fn(() => readOnlyProvider),
  GetReadWriteProvider: vi.fn(() => readWriteProvider),
}));

import { EntityDependencyResolver, RecordDependencyResolver, RecordMergeResolver } from '../resolvers/MergeRecordsResolver.js';
import type { AppContext } from '../types.js';
import type { PubSubEngine } from 'type-graphql';

function plainUser(): UserInfo {
  return new UserInfo(null, { ID: 'D1F1A0C4-0000-4000-8000-000000000001', Name: 'u', Email: 'user@example.com', IsActive: true, UserRoles: [] });
}

function guestUser(): UserInfo {
  const u = plainUser();
  u.IsMagicLinkAnonymous = true;
  return u;
}

function scopedUser(): UserInfo {
  const u = plainUser();
  u.MagicLinkScope = { ResourceID: 'A0000000-0000-4000-8000-000000000009' };
  return u;
}

function ctx(user: UserInfo | undefined): AppContext {
  return { dataSource: undefined, userPayload: user ? { userRecord: user } : undefined, providers: [] } as unknown as AppContext;
}

const pubSub = {} as PubSubEngine;
const key = { KeyValuePairs: [{ FieldName: 'ID', Value: '11111111-1111-1111-1111-111111111111' }] };
const mergeRequest = { EntityName: 'Accounts', SurvivingRecordCompositeKey: key, RecordsToMerge: [key] };

beforeEach(() => {
  vi.clearAllMocks();
});

describe('GetRecordDependencies', () => {
  it('passes the calling user to the provider', async () => {
    const user = plainUser();
    await new RecordDependencyResolver().GetRecordDependencies('Accounts', key as never, ctx(user), pubSub);
    expect(readOnlyProvider.GetRecordDependencies).toHaveBeenCalledTimes(1);
    expect(readOnlyProvider.GetRecordDependencies.mock.calls[0][2]).toBe(user);
  });

  it.each([
    ['magic-link guest', guestUser()],
    ['resource-scoped session', scopedUser()],
    ['missing user', undefined],
  ])('refuses the %s without calling the provider', async (_label, user) => {
    await expect(new RecordDependencyResolver().GetRecordDependencies('Accounts', key as never, ctx(user), pubSub)).rejects.toThrow(/scope-limited/);
    expect(readOnlyProvider.GetRecordDependencies).not.toHaveBeenCalled();
  });
});

describe('GetEntityDependencies', () => {
  it('serves an ordinary user', async () => {
    await new EntityDependencyResolver().GetEntityDependencies('Accounts', ctx(plainUser()), pubSub);
    expect(readOnlyProvider.GetEntityDependencies).toHaveBeenCalledWith('Accounts');
  });

  it('refuses a scope-limited session without calling the provider', async () => {
    await expect(new EntityDependencyResolver().GetEntityDependencies('Accounts', ctx(guestUser()), pubSub)).rejects.toThrow(/scope-limited/);
    expect(readOnlyProvider.GetEntityDependencies).not.toHaveBeenCalled();
  });
});

describe('MergeRecords', () => {
  it('refuses a scope-limited session without calling the provider', async () => {
    await expect(new RecordMergeResolver().MergeRecords(mergeRequest as never, ctx(scopedUser()), pubSub)).rejects.toThrow(/scope-limited/);
    expect(readWriteProvider.MergeRecords).not.toHaveBeenCalled();
  });
});
