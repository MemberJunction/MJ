/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { BaseRemotableOperation, type IMetadataProvider } from '@memberjunction/core';
import type { InboxPersonProfileModel } from '@memberjunction/inbox-core';
import { InboxEngine } from './inbox-engine.js';
import { InboxRemoteDataAdapter } from './inbox-remote-adapter.js';

function makeProvider(userId: string): IMetadataProvider {
  return {
    CurrentUser: { ID: userId, Name: `User ${userId}`, Email: `${userId}@acme.example` },
    EntityByName: () => undefined,
    RunView: async () => ({ Success: true, Results: [] }),
  } as unknown as IMetadataProvider;
}

describe('InboxRemoteDataAdapter.GetPersonProfile & InboxEngine user-scoped caching', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('invokes Inbox.GetPersonProfile, deduplicates concurrent calls across adapter instances, isolates users, and evicts on Invalidate', async () => {
    let callCount = 0;
    const sampleProfile: InboxPersonProfileModel = {
      DisplayName: 'Elena Rossi',
      Email: 'elena@acme.example',
      JobTitle: 'VP of Engineering',
      Department: 'Platform',
      CompanyName: 'Acme Corp',
      BusinessPhones: ['+1 555-0100'],
      MobilePhone: null,
      OfficeLocation: 'Zurich',
      AvatarDataUrl: null,
      IsExternal: false,
      ProviderSource: 'MicrosoftGraph',
      ProviderEnriched: true,
      LinkedRecords: [
        {
          EntityName: 'MJ: Users',
          RecordID: 'user-elena-1',
          DisplayName: 'Elena Rossi',
          Subtitle: 'VP of Engineering',
          Icon: 'fa-solid fa-user',
        },
      ],
    };

    const observedInputs: Array<{ BypassCache?: boolean }> = [];
    let nextCacheable = true;

    vi.spyOn(BaseRemotableOperation.prototype, 'Execute').mockImplementation(async function (
      this: BaseRemotableOperation<unknown, unknown>,
      input: unknown,
    ) {
      if (this.OperationKey === 'Inbox.GetPersonProfile') {
        callCount++;
        const payload = input as { BypassCache?: boolean } | undefined;
        observedInputs.push({ BypassCache: Boolean(payload?.BypassCache) });
        return {
          Success: true,
          Output: {
            Success: true,
            ProfileJSON: JSON.stringify(sampleProfile),
            Cached: false,
            Cacheable: nextCacheable,
          },
        };
      }
      return { Success: false, ErrorMessage: `Unexpected op ${this.OperationKey}` };
    });

    const providerA = makeProvider('user-a');
    const adapter1 = new InboxRemoteDataAdapter(providerA);
    const adapter2 = new InboxRemoteDataAdapter(providerA);

    // Concurrent calls from two separate adapter instances share one in-flight request!
    const [p1, p2] = await Promise.all([
      adapter1.GetPersonProfile({ Email: 'elena@acme.example', AccountID: 'acct-1' }),
      adapter2.GetPersonProfile({ Email: 'elena@acme.example', AccountID: 'acct-1' }),
    ]);
    expect(callCount).toBe(1);
    expect(observedInputs[0]?.BypassCache).toBe(false);
    expect(p1?.DisplayName).toBe('Elena Rossi');
    expect(p2?.LinkedRecords[0]?.RecordID).toBe('user-elena-1');

    // Subsequent call hits InboxEngine cache.
    const p3 = await new InboxRemoteDataAdapter(providerA).GetPersonProfile({
      Email: 'elena@acme.example',
      AccountID: 'acct-1',
    });
    expect(callCount).toBe(1);
    expect(p3?.JobTitle).toBe('VP of Engineering');

    // Different provider / user MUST NOT share cache!
    const providerB = makeProvider('user-b');
    await new InboxRemoteDataAdapter(providerB).GetPersonProfile({
      Email: 'elena@acme.example',
      AccountID: 'acct-1',
    });
    expect(callCount).toBe(2);

    // Invalidate evicts cached person profile AND sets BypassCache: true for EVERY distinct person
    // hovered within the bypass window (not just the first person)!
    InboxEngine.Invalidate(providerA);
    await new InboxRemoteDataAdapter(providerA).GetPersonProfile({
      Email: 'elena@acme.example',
      AccountID: 'acct-1',
    });
    expect(callCount).toBe(3);
    expect(observedInputs[2]?.BypassCache).toBe(true);

    await new InboxRemoteDataAdapter(providerA).GetPersonProfile({
      Email: 'second-person@acme.example',
      AccountID: 'acct-1',
    });
    expect(callCount).toBe(4);
    expect(observedInputs[3]?.BypassCache).toBe(true);

    // Non-cacheable transient responses (Cacheable: false) are NOT stored in InboxEngine cache.
    nextCacheable = false;
    await new InboxRemoteDataAdapter(providerA).GetPersonProfile({
      Email: 'transient@acme.example',
      AccountID: 'acct-1',
    });
    expect(callCount).toBe(5);
    nextCacheable = true;
    await new InboxRemoteDataAdapter(providerA).GetPersonProfile({
      Email: 'transient@acme.example',
      AccountID: 'acct-1',
    });
    expect(callCount).toBe(6);
  });

  it('prevents an in-flight pre-revocation fetch from repopulating InboxEngine cache after Invalidate', async () => {
    let releaseStale!: (value: { Ok: boolean; Profile: InboxPersonProfileModel | null; Cacheable: boolean }) => void;
    const provider = makeProvider('user-race');
    const staleProfile: InboxPersonProfileModel = {
      DisplayName: 'Stale',
      Email: 'race@acme.example',
      JobTitle: 'Old',
      Department: null,
      CompanyName: null,
      BusinessPhones: [],
      MobilePhone: null,
      OfficeLocation: null,
      AvatarDataUrl: null,
      IsExternal: false,
      ProviderSource: 'MicrosoftGraph',
      ProviderEnriched: true,
      LinkedRecords: [],
    };
    const freshProfile: InboxPersonProfileModel = { ...staleProfile, DisplayName: 'Fresh', JobTitle: 'New' };

    const stalePromise = InboxEngine.GetOrFetchPersonProfile(
      provider,
      'email:race@acme.example',
      () =>
        new Promise((resolve) => {
          releaseStale = resolve;
        }),
    );

    // Revocation happens mid-flight!
    InboxEngine.Invalidate(provider);

    // Resolve stale fetch -> MUST NOT populate cache!
    releaseStale({ Ok: true, Profile: staleProfile, Cacheable: true });
    await stalePromise;

    const fetcherCalls: boolean[] = [];
    const after = await InboxEngine.GetOrFetchPersonProfile(
      provider,
      'email:race@acme.example',
      async (bypass) => {
        fetcherCalls.push(bypass);
        return { Ok: true, Profile: freshProfile, Cacheable: true };
      },
    );
    expect(fetcherCalls).toEqual([true]);
    expect(after?.DisplayName).toBe('Fresh');
  });
});
