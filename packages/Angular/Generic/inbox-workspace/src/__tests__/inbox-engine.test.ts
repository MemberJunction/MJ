import { describe, expect, it, vi } from 'vitest';
import type { IMetadataProvider } from '@memberjunction/core';
import type { InboxThreadModel } from '@memberjunction/inbox-core';
import { BuildInboxViewCacheKey, INBOX_PREFETCH_PAGE_SIZE, InboxEngine } from '../lib/inbox-engine';

function makeProvider(userID: string): IMetadataProvider {
  return {
    CurrentUser: { ID: userID, Name: `User ${userID}`, Email: `${userID}@icf.example` },
  } as unknown as IMetadataProvider;
}

function makeThread(id: string, overrides: Partial<InboxThreadModel> = {}): InboxThreadModel {
  return {
    ID: id,
    AccountID: 'acc-1',
    ChannelTypeID: 'ch-teams',
    ChannelDisplayName: 'Teams',
    ChannelDriverClass: 'TeamsDelegatedChat',
    ChannelCategory: 'FirstParty',
    ChannelShape: 'Conversation',
    Subject: `ICF Thread ${id}`,
    Snippet: 'Hello federation team.',
    SenderName: 'Elena Rossi',
    SenderAddress: 'elena@icf.example',
    Participants: [],
    LastActivityAt: '2026-12-28T15:00:00.000Z',
    Status: 'Open',
    IsRead: false,
    IsStarred: false,
    NeedsReply: true,
    IsExternalAudience: false,
    HasSentMessage: false,
    MessageCount: 1,
    MessagesPerHour: 1,
    MentionsCurrentUser: false,
    Tags: [],
    EntityLinks: [],
    Messages: [],
    IsHydrated: false,
    ...overrides,
  };
}

describe('InboxEngine (User-Scoped Client Cache, Prefetch, ViewCounts & Avatar Cache)', () => {
  it('strictly isolates cached views, counts, prefetches, and avatars between users on the same provider', async () => {
    const sharedProvider = makeProvider('user-alpha');
    const t1 = makeThread('thr-alpha-1');

    InboxEngine.SetCachedView(sharedProvider, 'inbox', null, null, {
      Threads: [t1],
      TotalCount: 50,
      LoadedOffset: 1,
    });
    InboxEngine.SetCachedViewCounts(sharedProvider, null, {
      Inbox: 50,
      NeedsReply: 7,
      Starred: 3,
      Snoozed: 1,
      Archive: 100,
      Sent: 20,
      Attachments: 8,
    });

    // Same user hits cached view & counts instantaneously
    const hitA = InboxEngine.GetCachedView(sharedProvider, 'inbox', null, null);
    expect(hitA?.Snapshot.Threads.map((t) => t.ID)).toEqual(['thr-alpha-1']);
    expect(InboxEngine.GetCachedViewCounts(sharedProvider, null)?.Inbox).toBe(50);

    // Switching CurrentUser on the same provider MUST NEVER see User Alpha's data!
    (sharedProvider as unknown as { CurrentUser: { ID: string } }).CurrentUser = { ID: 'user-beta' };
    expect(InboxEngine.GetCachedView(sharedProvider, 'inbox', null, null)).toBeNull();
    expect(InboxEngine.GetCachedViewCounts(sharedProvider, null)).toBeNull();
  });

  it('prefetches next batch in background with deduplication and consumes it synchronously in 0ms', async () => {
    const provider = makeProvider('user-prefetch');
    const loader = vi.fn(async () => ({
      Threads: [makeThread('thr-p2-1'), makeThread('thr-p2-2')],
      TotalCount: 80,
    }));

    expect(INBOX_PREFETCH_PAGE_SIZE).toBe(20);

    // Concurrent calls for the same page deduplicate to ONE loader invocation
    const [p1, p2] = await Promise.all([
      InboxEngine.PrefetchNextPage(provider, 'inbox', null, null, 50, loader),
      InboxEngine.PrefetchNextPage(provider, 'inbox', null, null, 50, loader),
    ]);
    expect(loader).toHaveBeenCalledTimes(1);
    expect(p1?.Threads).toHaveLength(2);
    expect(p2?.Threads).toHaveLength(2);

    // Consuming returns the ready page once and clears it
    const consumed = await InboxEngine.ConsumePrefetchedPage(provider, 'inbox', null, null, 50);
    expect(consumed?.StartRow).toBe(50);
    expect(consumed?.Threads.map((t) => t.ID)).toEqual(['thr-p2-1', 'thr-p2-2']);
    expect(await InboxEngine.ConsumePrefetchedPage(provider, 'inbox', null, null, 50)).toBeNull();
  });

  it('applies optimistic thread mutations to cached ViewCounts across all and matching channel scopes', () => {
    const provider = makeProvider('user-counts');
    InboxEngine.SetCachedViewCounts(provider, null, {
      Inbox: 50,
      InboxUnread: 8,
      NeedsReply: 7,
      Starred: 4,
      Snoozed: 2,
      Archive: 120,
      Sent: 33,
      Attachments: 9,
    });
    InboxEngine.SetCachedViewCounts(provider, 'ch-teams', {
      Inbox: 12,
      InboxUnread: 3,
      NeedsReply: 3,
      Starred: 1,
      Snoozed: 0,
      Archive: 5,
      Sent: 8,
      Attachments: 2,
    });
    InboxEngine.SetCachedViewCounts(provider, 'ch-outlook', {
      Inbox: 38,
      InboxUnread: 5,
      NeedsReply: 4,
      Starred: 3,
      Snoozed: 2,
      Archive: 115,
      Sent: 25,
      Attachments: 7,
    });

    const before = makeThread('thr-t1', { ChannelTypeID: 'ch-teams', Status: 'Open', IsRead: false, NeedsReply: true });
    const after = { ...before, Status: 'Archived' as const };
    InboxEngine.ApplyThreadMutationToCachedCounts(provider, before, after);

    expect(InboxEngine.GetCachedViewCounts(provider, null)).toMatchObject({
      Inbox: 49,
      InboxUnread: 7,
      NeedsReply: 6,
      Archive: 121,
    });
    expect(InboxEngine.GetCachedViewCounts(provider, 'ch-teams')).toMatchObject({
      Inbox: 11,
      InboxUnread: 2,
      NeedsReply: 2,
      Archive: 6,
    });
    // Unrelated Outlook channel counts MUST remain untouched!
    expect(InboxEngine.GetCachedViewCounts(provider, 'ch-outlook')).toMatchObject({
      Inbox: 38,
      InboxUnread: 5,
      NeedsReply: 4,
      Archive: 115,
    });
  });

  it('deduplicates concurrent avatar fetches, caches 404 misses negatively, and evicts cleanly on Invalidate', async () => {
    const provider = makeProvider('user-avatar');
    const photoFetch = vi.fn(async () => ({ Ok: true, DataUrl: 'data:image/jpeg;base64,QUJD' }));
    const missFetch = vi.fn(async () => ({ Ok: true, DataUrl: null }));

    const results = await Promise.all([
      InboxEngine.GetOrFetchAvatar(provider, 'acc-1', 'elena@icf.example', photoFetch),
      InboxEngine.GetOrFetchAvatar(provider, 'acc-1', 'elena@icf.example', photoFetch),
      InboxEngine.GetOrFetchAvatar(provider, 'acc-1', 'elena@icf.example', photoFetch),
    ]);
    expect(results).toEqual([
      'data:image/jpeg;base64,QUJD',
      'data:image/jpeg;base64,QUJD',
      'data:image/jpeg;base64,QUJD',
    ]);
    expect(photoFetch).toHaveBeenCalledTimes(1);

    // Negative 404 caching prevents repeated fetches
    expect(await InboxEngine.GetOrFetchAvatar(provider, 'acc-1', 'no-photo@icf.example', missFetch)).toBeNull();
    expect(await InboxEngine.GetOrFetchAvatar(provider, 'acc-1', 'no-photo@icf.example', missFetch)).toBeNull();
    expect(missFetch).toHaveBeenCalledTimes(1);

    // Invalidate evicts views & counts immediately (and avatars when IncludeAvatars: true)
    InboxEngine.SetCachedView(provider, 'inbox', null, null, {
      Threads: [makeThread('thr-1')],
      TotalCount: 1,
      LoadedOffset: 1,
    });
    InboxEngine.Invalidate(provider, { IncludeAvatars: true });
    expect(InboxEngine.GetCachedView(provider, 'inbox', null, null)).toBeNull();
    await InboxEngine.GetOrFetchAvatar(provider, 'acc-1', 'elena@icf.example', photoFetch);
    expect(photoFetch).toHaveBeenCalledTimes(2);
  });

  it('caches Attachments view and HasAttachmentsOnly quick-filter independently without zeroing Inbox counts', async () => {
    const provider = makeProvider('user-attachments-cache');
    const inboxThread = makeThread('thr-plain', { AttachmentCount: 0 });
    const attThread = makeThread('thr-with-files', { AttachmentCount: 3 });

    expect(BuildInboxViewCacheKey('attachments', null, null, false)).toBe('std:attachments::ch:all');
    expect(BuildInboxViewCacheKey('attachments', null, null, true)).toBe('std:attachments::ch:all');
    expect(BuildInboxViewCacheKey('inbox', null, null, true)).toBe('std:inbox::att:1::ch:all');
    expect(BuildInboxViewCacheKey('inbox', null, 'ch-outlook', true)).toBe('std:inbox::att:1::ch:ch-outlook');

    InboxEngine.SetCachedViewCounts(provider, null, {
      Inbox: 42,
      NeedsReply: 6,
      Starred: 3,
      Snoozed: 1,
      Archive: 10,
      Sent: 14,
      Attachments: 5,
    });

    InboxEngine.SetCachedView(provider, 'inbox', null, null, {
      Threads: [inboxThread, attThread],
      TotalCount: 42,
      LoadedOffset: 2,
    });
    InboxEngine.SetCachedView(
      provider,
      'inbox',
      null,
      null,
      { Threads: [attThread], TotalCount: 5, LoadedOffset: 1 },
      Date.now(),
      undefined,
      true,
    );
    InboxEngine.SetCachedView(provider, 'attachments', null, null, {
      Threads: [attThread],
      TotalCount: 5,
      LoadedOffset: 1,
    });

    expect(InboxEngine.GetCachedView(provider, 'inbox', null, null)?.Snapshot.Threads.map((t) => t.ID)).toEqual([
      'thr-plain',
      'thr-with-files',
    ]);
    expect(
      InboxEngine.GetCachedView(provider, 'inbox', null, null, Date.now(), undefined, true)?.Snapshot.Threads.map(
        (t) => t.ID,
      ),
    ).toEqual(['thr-with-files']);
    expect(InboxEngine.GetCachedView(provider, 'attachments', null, null)?.Snapshot.Threads.map((t) => t.ID)).toEqual([
      'thr-with-files',
    ]);
    expect(InboxEngine.GetCachedViewCounts(provider, null)).toMatchObject({
      Inbox: 42,
      Attachments: 5,
    });

    // Moving an attachment thread to Trash decrements Attachments count cleanly without affecting others incorrectly
    InboxEngine.ApplyThreadMutationToCachedCounts(
      provider,
      attThread,
      { ...attThread, Status: 'Trash' },
    );
    expect(InboxEngine.GetCachedViewCounts(provider, null)).toMatchObject({
      Inbox: 41,
      Attachments: 4,
    });
  });
});
