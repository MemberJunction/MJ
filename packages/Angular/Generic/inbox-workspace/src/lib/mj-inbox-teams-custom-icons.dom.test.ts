/**
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { IMetadataProvider } from '@memberjunction/core';
import {
  InboxGetAgentSlotContributionsOperation,
  InboxGetEffectiveGovernancePolicyOperation,
  InboxGetThreadOperation,
  InboxListChannelsOperation,
  InboxListRulesOperation,
  InboxListThreadsOperation,
} from '@memberjunction/core-entities';
import { InboxEngine } from './inbox-engine.js';
import { InboxRemoteDataAdapter, ScrubRevokedThreadState } from './inbox-remote-adapter.js';

const CT_TEAMS_CH_ID = 'aaaaaaaa-2222-4222-8222-111111111111';
const ACCT_TEAMS_CH_ID = 'bbbbbbbb-2222-4222-8222-111111111111';
const THR_CH_ID = 'cccccccc-2222-4222-8222-111111111111';
const TEAM_ICON_DATA_URL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

function makeMockProvider(): IMetadataProvider {
  return {
    CurrentUser: { ID: 'user-alex', Name: 'Alex Morgan', Email: 'alex.morgan@northstar.example' },
    EntityByName: () => undefined,
    RunView: async () => ({ Success: true, Results: [] }),
  } as unknown as IMetadataProvider;
}

describe('InboxRemoteDataAdapter custom Teams Channel & Group Chat icon propagation', () => {
  let activeProvider: IMetadataProvider | null = null;

  function createTrackedProvider(): IMetadataProvider {
    activeProvider = makeMockProvider();
    return activeProvider;
  }

  afterEach(() => {
    vi.restoreAllMocks();
    if (activeProvider) {
      InboxEngine.Invalidate(activeProvider, { IncludeAvatars: true });
      activeProvider = null;
    }
  });

  it('propagates ChannelIconUrl and ThreadAvatarUrl through LoadWorkspaceData, HydrateThread, FetchThreadByID, and ScrubRevokedThreadState', async () => {
    vi.spyOn(InboxListChannelsOperation.prototype, 'Execute').mockResolvedValue({
      Success: true,
      Output: {
        ChannelTypesJSON: JSON.stringify([
          {
            ID: CT_TEAMS_CH_ID,
            Name: 'Teams Channels',
            DisplayName: 'Teams Channels',
            DriverClass: 'TeamsDelegatedChannels',
            Category: 'First Party',
            AuthMode: 'OAuth Delegated',
            Icon: 'fa-solid fa-hashtag',
            IsActive: true,
            CapabilitiesJSON: JSON.stringify({
              Shape: 'Conversation',
              ConversationModel: 'channel-threaded',
              SupportedReplyModes: ['reply'],
              SupportsRichHtml: true,
              SupportsThreads: true,
            }),
          },
        ]),
        AccountsJSON: JSON.stringify([
          {
            ID: ACCT_TEAMS_CH_ID,
            ChannelTypeID: CT_TEAMS_CH_ID,
            DisplayLabel: 'Teams Channels',
            AddressOrHandle: 'alex.morgan@northstar.example',
            AccountScope: 'Personal',
            HealthStatus: 'Healthy',
            IsActive: true,
          },
        ]),
        ConnectedAccountsJSON: '[]',
      },
    } as Awaited<ReturnType<InboxListChannelsOperation['Execute']>>);

    vi.spyOn(InboxListThreadsOperation.prototype, 'Execute').mockResolvedValue({
      Success: true,
      Output: {
        ThreadsJSON: JSON.stringify([
          {
            ID: THR_CH_ID,
            AccountID: ACCT_TEAMS_CH_ID,
            Subject: 'Sprint Sync',
            Snippet: 'Agenda ready.',
            Status: 'Open',
            IsRead: false,
            MessageCount: 1,
          },
        ]),
        ThreadSummariesJSON: JSON.stringify([
          {
            ThreadID: THR_CH_ID,
            SenderName: 'Matt Johnson',
            SenderAddress: 'matt@northstar.example',
            Participants: [],
            HasSentMessage: false,
            MessagesPerHour: 1,
            MentionsCurrentUser: false,
            Tags: [],
            SourceChannelKind: 'Teams',
            ContainerName: 'Northstar Industrial',
            SubContainerName: 'General',
            ChannelIconUrl: TEAM_ICON_DATA_URL,
            ThreadAvatarUrl: TEAM_ICON_DATA_URL,
          },
        ]),
        TotalCount: 1,
      },
    } as Awaited<ReturnType<InboxListThreadsOperation['Execute']>>);

    vi.spyOn(InboxListRulesOperation.prototype, 'Execute').mockResolvedValue({
      Success: true,
      Output: { RulesJSON: '[]' },
    } as Awaited<ReturnType<InboxListRulesOperation['Execute']>>);
    vi.spyOn(InboxGetEffectiveGovernancePolicyOperation.prototype, 'Execute').mockResolvedValue({
      Success: true,
      Output: { EffectivePolicyJSON: '{}', LockedByTierJSON: '{}', AppliedPolicyIDsJSON: '[]' },
    } as Awaited<ReturnType<InboxGetEffectiveGovernancePolicyOperation['Execute']>>);
    vi.spyOn(InboxGetAgentSlotContributionsOperation.prototype, 'Execute').mockResolvedValue({
      Success: true,
      Output: { ContributionsJSON: '[]', EnabledExtensionCount: 0 },
    } as Awaited<ReturnType<InboxGetAgentSlotContributionsOperation['Execute']>>);

    vi.spyOn(InboxGetThreadOperation.prototype, 'Execute').mockResolvedValue({
      Success: true,
      Output: {
        Found: true,
        ThreadJSON: JSON.stringify({
          ID: THR_CH_ID,
          AccountID: ACCT_TEAMS_CH_ID,
          Subject: 'Sprint Sync',
          Snippet: 'Agenda ready.',
          Status: 'Open',
          IsRead: false,
          MessageCount: 1,
        }),
        MessagesJSON: '[]',
        LinksJSON: '[]',
        ReanchoredLinksJSON: '[]',
        TagsJSON: '[]',
        ChannelIconUrl: TEAM_ICON_DATA_URL,
        ThreadAvatarUrl: TEAM_ICON_DATA_URL,
      },
    } as unknown as Awaited<ReturnType<InboxGetThreadOperation['Execute']>>);

    const adapter = new InboxRemoteDataAdapter(createTrackedProvider());
    const data = await adapter.LoadWorkspaceData({ View: 'inbox', Limit: 10 });
    expect(data.Threads[0]?.ChannelIconUrl).toBe(TEAM_ICON_DATA_URL);
    expect(data.Threads[0]?.ThreadAvatarUrl).toBe(TEAM_ICON_DATA_URL);

    // Deep-linked FetchThreadByID also receives ChannelIconUrl & ThreadAvatarUrl directly from Inbox.GetThread
    const deepLinked = await adapter.FetchThreadByID(THR_CH_ID, data.Accounts, data.ChannelTypes);
    expect(deepLinked?.ChannelIconUrl).toBe(TEAM_ICON_DATA_URL);
    expect(deepLinked?.ThreadAvatarUrl).toBe(TEAM_ICON_DATA_URL);

    // ScrubRevokedThreadState clears custom icon URLs cleanly on permission revocation
    const scrubbed = ScrubRevokedThreadState(deepLinked!, 'Access revoked');
    expect(scrubbed.ChannelIconUrl).toBeNull();
    expect(scrubbed.ThreadAvatarUrl).toBeNull();
  });
});
