import '@angular/compiler';
import { describe, it, expect, vi, afterEach } from 'vitest';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import { DataCacheService } from '../lib/services/data-cache.service';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}

const TEST_USER = { ID: 'user-1', Name: 'Test User' } as UserInfo;
const CONV_ID = 'aaaaaaaa-0000-4000-8000-000000000001';
const DETAIL_ID = 'bbbbbbbb-0000-4000-8000-000000000001';

describe('DataCacheService concurrency, epoch, and RefreshEntity guards', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('deduplicates concurrent GetConversation calls and returns the same instance without duplicates', async () => {
    const cache = new DataCacheService();
    const loadGate = deferred<boolean>();
    const getEntityObject = vi.fn(async () => ({
      ID: CONV_ID,
      Load: vi.fn().mockReturnValue(loadGate.promise),
    }));
    cache.Provider = { GetEntityObject: getEntityObject } as unknown as IMetadataProvider;

    const p1 = cache.GetConversation(CONV_ID, TEST_USER);
    const p2 = cache.GetConversation(CONV_ID.toUpperCase(), TEST_USER);

    loadGate.resolve(true);
    const [r1, r2] = await Promise.all([p1, p2]);

    expect(r1).toBe(r2);
    expect(getEntityObject).toHaveBeenCalledTimes(1);
    expect(cache.GetCachedConversations()).toHaveLength(1);
  });

  it('deduplicates concurrent GetConversationDetail calls without duplicates', async () => {
    const cache = new DataCacheService();
    const loadGate = deferred<boolean>();
    const getEntityObject = vi.fn(async () => ({
      ID: DETAIL_ID,
      ConversationID: CONV_ID,
      Load: vi.fn().mockReturnValue(loadGate.promise),
    }));
    cache.Provider = { GetEntityObject: getEntityObject } as unknown as IMetadataProvider;

    const p1 = cache.GetConversationDetail(DETAIL_ID, TEST_USER);
    const p2 = cache.GetConversationDetail(DETAIL_ID.toUpperCase(), TEST_USER);

    loadGate.resolve(true);
    const [r1, r2] = await Promise.all([p1, p2]);

    expect(r1).toBe(r2);
    expect(getEntityObject).toHaveBeenCalledTimes(1);
    expect(cache.GetStats().conversationDetails).toBe(1);
  });

  it('does not cache an in-flight GetConversation that finishes after Clear()', async () => {
    const cache = new DataCacheService();
    const loadGate = deferred<boolean>();
    cache.Provider = {
      GetEntityObject: vi.fn(async () => ({
        ID: CONV_ID,
        Load: vi.fn().mockReturnValue(loadGate.promise),
      })),
    } as unknown as IMetadataProvider;

    const pending = cache.GetConversation(CONV_ID, TEST_USER);
    cache.Clear();

    loadGate.resolve(true);
    await pending;

    expect(cache.GetCachedConversations()).toHaveLength(0);
  });

  it('clears cached conversations when RefreshEntity is called with MJ: Conversations', async () => {
    const cache = new DataCacheService();
    cache.Provider = {
      GetEntityObject: vi.fn(async () => ({
        ID: CONV_ID,
        Load: vi.fn().mockResolvedValue(true),
      })),
    } as unknown as IMetadataProvider;

    await cache.GetConversation(CONV_ID, TEST_USER);
    expect(cache.GetCachedConversations()).toHaveLength(1);

    await cache.RefreshEntity('MJ: Conversations');
    expect(cache.GetCachedConversations()).toHaveLength(0);
  });
});
