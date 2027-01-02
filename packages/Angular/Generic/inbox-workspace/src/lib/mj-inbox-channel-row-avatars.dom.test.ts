/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { BaseRemotableOperation, type IMetadataProvider } from '@memberjunction/core';
import {
  InboxGetThreadOperation,
  InboxListChannelsOperation,
  InboxListThreadsOperation,
  InboxListRulesOperation,
  InboxGetEffectiveGovernancePolicyOperation,
  InboxGetAgentSlotContributionsOperation,
} from '@memberjunction/core-entities';
import { MJInboxWorkspaceController } from '@memberjunction/inbox-core/dom';
import { InboxEngine } from './inbox-engine.js';
import { InboxRemoteDataAdapter, ScrubRevokedThreadState } from './inbox-remote-adapter.js';

const CT_TEAMS_CH_ID = 'aaaaaaaa-1111-4111-8111-111111111111';
const ACCT_TEAMS_CH_ID = 'bbbbbbbb-1111-4111-8111-111111111111';
const THR_BENJAMIN_ID = 'cccccccc-1111-4111-8111-111111111111';
const THR_TRENT_ID = 'dddddddd-1111-4111-8111-111111111111';
const MSG_BENJAMIN_ID = 'eeeeeeee-1111-4111-8111-111111111111';
const BENJAMIN_AAD_ID = '11111111-aaaa-4bbb-8ccc-111111111111';
const TRENT_AAD_ID = '22222222-aaaa-4bbb-8ccc-222222222222';
const BENJAMIN_PHOTO = 'data:image/jpeg;base64,QkVOSkFNSU5fUEhPVE8=';
const TRENT_PHOTO = 'data:image/jpeg;base64,VFJFTlRfUEhPVE8=';

function makeMockProvider(): IMetadataProvider {
  return {
    CurrentUser: { ID: 'user-amith', Name: 'Amith Nagarajan', Email: 'amith@bluecypress.io' },
    EntityByName: () => undefined,
    RunView: async () => ({ Success: true, Results: [] }),
  } as unknown as IMetadataProvider;
}

describe('InboxRemoteDataAdapter Teams Channel avatar resolution (middle column + right pane parity)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    InboxEngine.Invalidate();
    document.body.innerHTML = '';
  });

  it('maps SenderExternalUserID from ThreadSummariesJSON and hydrates Teams channel avatars identically in middle column and right pane', async () => {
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
              SupportsReactions: true,
            }),
          },
        ]),
        AccountsJSON: JSON.stringify([
          {
            ID: ACCT_TEAMS_CH_ID,
            ChannelTypeID: CT_TEAMS_CH_ID,
            DisplayLabel: 'Teams Channels',
            AddressOrHandle: 'amith@bluecypress.io',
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
            ID: THR_BENJAMIN_ID,
            AccountID: ACCT_TEAMS_CH_ID,
            Subject: 'Opus and Sonnet 5.6',
            Snippet: 'Comparing reasoning speed across models.',
            Status: 'Open',
            IsRead: false,
            MessageCount: 2,
            LastMessageAt: '2027-01-01T12:00:00.000Z',
          },
          {
            ID: THR_TRENT_ID,
            AccountID: ACCT_TEAMS_CH_ID,
            Subject: 'Q1 Launch Checklist',
            Snippet: 'All checks are green on staging.',
            Status: 'Open',
            IsRead: true,
            MessageCount: 1,
            LastMessageAt: '2027-01-01T11:00:00.000Z',
          },
        ]),
        ThreadSummariesJSON: JSON.stringify([
          {
            ThreadID: THR_BENJAMIN_ID,
            SenderName: 'Benjamin Lee',
            SenderAddress: '',
            SenderExternalUserID: BENJAMIN_AAD_ID,
            Participants: [
              { Name: 'Benjamin Lee', Address: '', ExternalUserID: BENJAMIN_AAD_ID, IsExternal: false },
            ],
            HasSentMessage: false,
            MessagesPerHour: 1,
            MentionsCurrentUser: false,
            Tags: [],
            SourceChannelKind: 'Teams',
            ContainerName: 'Blue Cypress',
            SubContainerName: 'General',
          },
          {
            ThreadID: THR_TRENT_ID,
            SenderName: 'Trent Bailey',
            SenderAddress: '',
            SenderExternalUserID: TRENT_AAD_ID,
            Participants: [
              { Name: 'Trent Bailey', Address: '', ExternalUserID: TRENT_AAD_ID, IsExternal: false },
            ],
            HasSentMessage: false,
            MessagesPerHour: 1,
            MentionsCurrentUser: false,
            Tags: [],
            SourceChannelKind: 'Teams',
            ContainerName: 'Blue Cypress',
            SubContainerName: 'Engineering',
          },
        ]),
        TotalCount: 2,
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
          ID: THR_BENJAMIN_ID,
          AccountID: ACCT_TEAMS_CH_ID,
          Subject: 'Opus and Sonnet 5.6',
          Snippet: 'Comparing reasoning speed across models.',
          Status: 'Open',
          IsRead: false,
          MessageCount: 1,
        }),
        MessagesJSON: JSON.stringify([
          {
            ID: MSG_BENJAMIN_ID,
            ThreadID: THR_BENJAMIN_ID,
            Direction: 'Inbound',
            MessageKind: 'Original',
            SenderName: 'Benjamin Lee',
            SenderAddress: null,
            RecipientsJSON: '[]',
            Subject: 'Opus and Sonnet 5.6',
            BodyPlainText: 'Comparing reasoning speed across models.',
            MetadataJSON: JSON.stringify({
              teamsSenderUserId: BENJAMIN_AAD_ID,
              containerName: 'Blue Cypress',
              subContainerName: 'General',
            }),
            ReceivedAt: '2027-01-01T12:00:00.000Z',
            IsDraft: false,
            OutboxState: 'None',
          },
        ]),
        LinksJSON: '[]',
        ReanchoredLinksJSON: '[]',
        TagsJSON: '[]',
      },
    } as Awaited<ReturnType<InboxGetThreadOperation['Execute']>>);

    const avatarOpSpy = vi.spyOn(BaseRemotableOperation.prototype, 'Execute').mockImplementation(
      async function (this: { OperationKey?: string }, input: unknown) {
        if (this.OperationKey === 'Inbox.GetParticipantAvatar') {
          const req = input as { AccountID: string; UserIdentifier: string };
          if (req.UserIdentifier === BENJAMIN_AAD_ID) {
            return { Success: true, Output: { Success: true, DataUrl: BENJAMIN_PHOTO, Cached: false } };
          }
          if (req.UserIdentifier === TRENT_AAD_ID) {
            return { Success: true, Output: { Success: true, DataUrl: TRENT_PHOTO, Cached: false } };
          }
          return { Success: true, Output: { Success: true, DataUrl: null, Cached: false } };
        }
        return { Success: false, Output: null };
      },
    );

    const adapter = new InboxRemoteDataAdapter(makeMockProvider());
    const data = await adapter.LoadWorkspaceData({ View: 'inbox', Limit: 20 });

    // Verify unhydrated thread summaries preserve SenderExternalUserID
    expect(data.Threads[0]?.SenderExternalUserID).toBe(BENJAMIN_AAD_ID);
    expect(data.Threads[1]?.SenderExternalUserID).toBe(TRENT_AAD_ID);

    // Hydrate Benjamin's thread (where SenderAddress is null and only MetadataJSON.teamsSenderUserId is stored)
    const hydratedBenjamin = await adapter.HydrateThread(data.Threads[0]!, data.Accounts, ['bluecypress.io']);
    expect(hydratedBenjamin.SenderExternalUserID).toBe(BENJAMIN_AAD_ID);
    expect(hydratedBenjamin.Participants).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ Name: 'Benjamin Lee', ExternalUserID: BENJAMIN_AAD_ID }),
      ]),
    );
    expect(hydratedBenjamin.Messages[0]?.SenderExternalUserID).toBe(BENJAMIN_AAD_ID);

    // Mount workspace and confirm BOTH middle-column channel rows AND right-pane card render real <img> photos
    const host = document.createElement('div');
    document.body.appendChild(host);
    const ws = new MJInboxWorkspaceController({
      Data: {
        ...data,
        Threads: [hydratedBenjamin, data.Threads[1]!],
      },
      CurrentUserAddress: 'amith@bluecypress.io',
      Callbacks: {
        OnResolveParticipantAvatar: (accountID, userIdentifier) =>
          adapter.GetParticipantAvatar(accountID, userIdentifier),
      },
    });
    ws.Mount(host);

    // Wait deterministically for async lazy avatar photo hydration in both panes
    await vi.waitFor(() => {
      const benRowImg = host.querySelector<HTMLImageElement>(
        `[data-testid="inbox-thread-row-${THR_BENJAMIN_ID}"] .mj-inbox-channel-author-avatar img.mj-inbox-avatar-img`,
      );
      const trentRowImg = host.querySelector<HTMLImageElement>(
        `[data-testid="inbox-thread-row-${THR_TRENT_ID}"] .mj-inbox-channel-author-avatar img.mj-inbox-avatar-img`,
      );
      const rightPaneImg = host.querySelector<HTMLImageElement>(
        `[data-testid="inbox-msg-${MSG_BENJAMIN_ID}"] .mj-inbox-channel-post-avatar img.mj-inbox-avatar-img`,
      );
      expect(benRowImg?.src).toBe(BENJAMIN_PHOTO);
      expect(trentRowImg?.src).toBe(TRENT_PHOTO);
      expect(rightPaneImg?.src).toBe(BENJAMIN_PHOTO);
    });

    expect(avatarOpSpy).toHaveBeenCalled();

    // Verify ScrubRevokedThreadState clears SenderExternalUserID cleanly
    const scrubbed = ScrubRevokedThreadState(hydratedBenjamin, 'Access revoked');
    expect(scrubbed.SenderExternalUserID).toBeNull();

    ws.Destroy();
  });

  it('marks outbound UUID-sender messages as IsSelf during 1:1 DM hydration so DMs never become group avatars', async () => {
    const CT_DM_ID = '11111111-dddd-4111-8111-111111111111';
    const ACCT_DM_ID = '22222222-dddd-4111-8111-111111111111';
    const THR_DM_ID = '33333333-dddd-4111-8111-111111111111';
    const SELF_AAD_ID = '44444444-dddd-4111-8111-111111111111';
    const PEER_AAD_ID = '55555555-dddd-4111-8111-111111111111';

    vi.spyOn(InboxListChannelsOperation.prototype, 'Execute').mockResolvedValue({
      Success: true,
      Output: {
        ChannelTypesJSON: JSON.stringify([
          {
            ID: CT_DM_ID,
            Name: 'Teams Messages',
            DisplayName: 'Teams Messages',
            DriverClass: 'TeamsDelegatedChat',
            Category: 'First Party',
            AuthMode: 'OAuth Delegated',
            Icon: 'fa-solid fa-comment',
            IsActive: true,
            CapabilitiesJSON: JSON.stringify({
              Shape: 'Conversation',
              ConversationModel: 'chat-stream',
              SupportedReplyModes: ['reply'],
              SupportsRichHtml: true,
              SupportsThreads: true,
            }),
          },
        ]),
        AccountsJSON: JSON.stringify([
          {
            ID: ACCT_DM_ID,
            ChannelTypeID: CT_DM_ID,
            DisplayLabel: 'Teams Messages',
            AddressOrHandle: 'amith@bluecypress.io',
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
            ID: THR_DM_ID,
            AccountID: ACCT_DM_ID,
            Subject: 'Benjamin Lee',
            Snippet: 'Sounds good!',
            Status: 'Open',
            IsRead: true,
            MessageCount: 2,
          },
        ]),
        ThreadSummariesJSON: JSON.stringify([
          {
            ThreadID: THR_DM_ID,
            SenderName: 'Benjamin Lee',
            SenderAddress: 'benjamin@bluecypress.io',
            Participants: [
              { Name: 'Amith Nagarajan', Address: 'amith@bluecypress.io', IsSelf: true, IsExternal: false },
              { Name: 'Benjamin Lee', Address: 'benjamin@bluecypress.io', ExternalUserID: PEER_AAD_ID, IsExternal: false },
            ],
            HasSentMessage: true,
            MessagesPerHour: 1,
            MentionsCurrentUser: false,
            Tags: [],
            SourceChannelKind: 'Teams',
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
          ID: THR_DM_ID,
          AccountID: ACCT_DM_ID,
          Subject: 'Benjamin Lee',
          Snippet: 'Sounds good!',
          Status: 'Open',
          IsRead: true,
          MessageCount: 2,
        }),
        MessagesJSON: JSON.stringify([
          {
            ID: '66666666-dddd-4111-8111-111111111111',
            ThreadID: THR_DM_ID,
            Direction: 'Inbound',
            MessageKind: 'Original',
            SenderName: 'Benjamin Lee',
            SenderAddress: 'benjamin@bluecypress.io',
            RecipientsJSON: JSON.stringify([
              { Name: 'Amith Nagarajan', Address: 'amith@bluecypress.io', Role: 'To', IsExternal: false },
            ]),
            Subject: 'Benjamin Lee',
            BodyPlainText: 'Ready for review?',
            MetadataJSON: JSON.stringify({ teamsSenderUserId: PEER_AAD_ID }),
            ReceivedAt: '2027-01-01T12:00:00.000Z',
            IsDraft: false,
            OutboxState: 'None',
          },
          {
            ID: '77777777-dddd-4111-8111-111111111111',
            ThreadID: THR_DM_ID,
            Direction: 'Outbound',
            MessageKind: 'Reply',
            SenderName: 'Amith Nagarajan',
            // User's own outbound Teams chat message with UUID SenderAddress (no email)
            SenderAddress: SELF_AAD_ID,
            RecipientsJSON: JSON.stringify([
              { Name: 'Benjamin Lee', Address: 'benjamin@bluecypress.io', Role: 'To', IsExternal: false },
            ]),
            Subject: 'Benjamin Lee',
            BodyPlainText: 'Sounds good!',
            MetadataJSON: JSON.stringify({ teamsSenderUserId: SELF_AAD_ID }),
            SentAt: '2027-01-01T12:05:00.000Z',
            IsDraft: false,
            OutboxState: 'Sent',
          },
        ]),
        LinksJSON: '[]',
        ReanchoredLinksJSON: '[]',
        TagsJSON: '[]',
      },
    } as Awaited<ReturnType<InboxGetThreadOperation['Execute']>>);

    const adapter = new InboxRemoteDataAdapter(makeMockProvider());
    const data = await adapter.LoadWorkspaceData({ View: 'inbox', Limit: 20 });
    const hydrated = await adapter.HydrateThread(data.Threads[0]!, data.Accounts, ['bluecypress.io']);

    // Outbound UUID self message must merge into self (marked IsSelf) and NOT add a duplicate non-self peer
    const nonSelfPeers = hydrated.Participants.filter(
      (p) => !p.IsSelf && p.Address.toLowerCase() !== 'amith@bluecypress.io',
    );
    expect(nonSelfPeers).toHaveLength(1);
    expect(nonSelfPeers[0]?.Name).toBe('Benjamin Lee');

    const host = document.createElement('div');
    document.body.appendChild(host);
    const ws = new MJInboxWorkspaceController({
      Data: { ...data, Threads: [hydrated] },
      CurrentUserAddress: 'amith@bluecypress.io',
    });
    ws.Mount(host);

    const dmRow = host.querySelector<HTMLElement>(`[data-testid="inbox-thread-row-${THR_DM_ID}"]`);
    expect(dmRow?.dataset['conversationGroup']).toBeUndefined();
    expect(dmRow?.querySelector('[data-testid="inbox-dm-avatar"]')).toBeTruthy();
    expect(dmRow?.querySelector('[data-testid="inbox-composite-avatar"]')).toBeNull();

    ws.Destroy();
  });
});
