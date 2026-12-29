/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import type { IMetadataProvider } from '@memberjunction/core';
import {
  OUTLOOK_EMAIL_ALLOWED_EMOJIS,
  UNSUPPORTED_REACTION_CAPABILITIES,
  type InboxChannelTypeModel,
} from '@memberjunction/inbox-core';
import {
  InboxGetThreadOperation,
  InboxListChannelsOperation,
  InboxListThreadsOperation,
  InboxListRulesOperation,
  InboxGetEffectiveGovernancePolicyOperation,
  InboxGetAgentSlotContributionsOperation,
} from '@memberjunction/core-entities';
import { InboxRemoteDataAdapter } from './inbox-remote-adapter.js';
import { MJInboxThreadDetailController } from '@memberjunction/inbox-core/dom';

const CT_OUTLOOK_ID = '99999999-1111-4111-8111-111111111111';
const CT_GMAIL_ID = '99999999-2222-4222-8222-222222222222';
const ACCT_OUTLOOK_ID = '88888888-1111-4111-8111-111111111111';
const ACCT_GMAIL_ID = '88888888-2222-4222-8222-222222222222';
const THR_OUTLOOK_ID = '77777777-1111-4111-8111-111111111111';
const THR_GMAIL_ID = '77777777-2222-4222-8222-222222222222';
const MSG_OUTLOOK_ID = '66666666-1111-4111-8111-111111111111';
const MSG_GMAIL_ID = '66666666-2222-4222-8222-222222222222';

function makeMockProvider(): IMetadataProvider {
  return {
    CurrentUser: { ID: 'user-claire', Name: 'Claire Dubois', Email: 'claire@cheese-federation.org' },
    EntityByName: () => undefined,
    RunView: async () => ({ Success: true, Results: [] }),
  } as unknown as IMetadataProvider;
}

describe('InboxRemoteDataAdapter ReactionCapabilities hydration & DOM enforcement', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('hydrates M365 Outlook Email 6-emoji restriction and Gmail unsupported capabilities end-to-end into the DOM', async () => {
    vi.spyOn(InboxListChannelsOperation.prototype, 'Execute').mockResolvedValue({
      Success: true,
      Output: {
        ChannelTypesJSON: JSON.stringify([
          {
            ID: CT_OUTLOOK_ID,
            Name: 'OutlookGraph',
            DisplayName: 'Outlook',
            DriverClass: 'OutlookGraph',
            Category: 'First Party',
            AuthMode: 'OAuth Delegated',
            Icon: 'fa-solid fa-envelope',
            IsActive: true,
            CapabilitiesJSON: JSON.stringify({
              Shape: 'Mail',
              SupportsRichHtml: true,
              SupportsThreads: true,
              SupportsAttachments: true,
              SupportsReactions: true,
              ReactionCapabilities: {
                Supported: true,
                AllowedEmojis: OUTLOOK_EMAIL_ALLOWED_EMOJIS,
                SupportsRemove: true,
                MaxPerMessagePerUser: 1,
              },
            }),
          },
          {
            ID: CT_GMAIL_ID,
            Name: 'GmailOAuth',
            DisplayName: 'Gmail',
            DriverClass: 'GmailOAuth',
            Category: 'First Party',
            AuthMode: 'OAuth Delegated',
            Icon: 'fa-solid fa-envelope',
            IsActive: true,
            CapabilitiesJSON: JSON.stringify({
              Shape: 'Mail',
              SupportsRichHtml: true,
              SupportsThreads: true,
              SupportsAttachments: true,
              SupportsReactions: false,
              ReactionCapabilities: UNSUPPORTED_REACTION_CAPABILITIES,
            }),
          },
        ]),
        AccountsJSON: JSON.stringify([
          {
            ID: ACCT_OUTLOOK_ID,
            ChannelTypeID: CT_OUTLOOK_ID,
            DisplayLabel: 'Claire Outlook',
            AddressOrHandle: 'claire@cheese-federation.org',
            AccountScope: 'Personal',
            HealthStatus: 'Healthy',
            IsActive: true,
          },
          {
            ID: ACCT_GMAIL_ID,
            ChannelTypeID: CT_GMAIL_ID,
            DisplayLabel: 'Claire Gmail',
            AddressOrHandle: 'claire@more-cheese.example',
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
          { ID: THR_OUTLOOK_ID, AccountID: ACCT_OUTLOOK_ID, Subject: 'Comte Aging Notes', Snippet: 'Looks great!', Status: 'Open', IsRead: true },
          { ID: THR_GMAIL_ID, AccountID: ACCT_GMAIL_ID, Subject: 'External Shipping Invoice', Snippet: 'Attached PDF', Status: 'Open', IsRead: true },
        ]),
        ThreadSummariesJSON: JSON.stringify([
          {
            ThreadID: THR_OUTLOOK_ID,
            SenderName: 'Marco Bellini',
            SenderAddress: 'marco@cheese-federation.org',
            Participants: [],
            HasSentMessage: false,
            MessagesPerHour: 1,
            MentionsCurrentUser: false,
            Tags: [],
            SourceChannelKind: 'Email',
            ReactionCapabilities: {
              Supported: true,
              AllowedEmojis: OUTLOOK_EMAIL_ALLOWED_EMOJIS,
              SupportsRemove: true,
              MaxPerMessagePerUser: 1,
            },
          },
          {
            ThreadID: THR_GMAIL_ID,
            SenderName: 'Elena Rossi',
            SenderAddress: 'elena@artisanal-dairy.example',
            Participants: [],
            HasSentMessage: false,
            MessagesPerHour: 1,
            MentionsCurrentUser: false,
            Tags: [],
            SourceChannelKind: 'Email',
            ReactionCapabilities: UNSUPPORTED_REACTION_CAPABILITIES,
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
      Output: {
        EffectivePolicyJSON: JSON.stringify({ InternalDomains: ['cheese-federation.org'] }),
        LockedByTierJSON: '{}',
        AppliedPolicyIDsJSON: '[]',
      },
    } as Awaited<ReturnType<InboxGetEffectiveGovernancePolicyOperation['Execute']>>);

    vi.spyOn(InboxGetAgentSlotContributionsOperation.prototype, 'Execute').mockResolvedValue({
      Success: true,
      Output: { ContributionsJSON: '{}' },
    } as Awaited<ReturnType<InboxGetAgentSlotContributionsOperation['Execute']>>);

    vi.spyOn(InboxGetThreadOperation.prototype, 'Execute').mockImplementation(async (input) => {
      const isOutlook = input.ThreadID === THR_OUTLOOK_ID;
      return {
        Success: true,
        Output: {
          Found: true,
          ThreadJSON: JSON.stringify({
            ID: input.ThreadID,
            AccountID: isOutlook ? ACCT_OUTLOOK_ID : ACCT_GMAIL_ID,
            Subject: isOutlook ? 'Comte Aging Notes' : 'External Shipping Invoice',
            Status: 'Open',
            IsRead: true,
          }),
          MessagesJSON: JSON.stringify([
            {
              ID: isOutlook ? MSG_OUTLOOK_ID : MSG_GMAIL_ID,
              ThreadID: input.ThreadID,
              MessageKind: 'Original',
              Direction: 'Inbound',
              SourceChannelKind: 'Email',
              SenderName: isOutlook ? 'Marco Bellini' : 'Elena Rossi',
              SenderAddress: isOutlook ? 'marco@cheese-federation.org' : 'elena@artisanal-dairy.example',
              RecipientsJSON: '[]',
              Subject: isOutlook ? 'Comte Aging Notes' : 'External Shipping Invoice',
              BodyPlainText: 'Hello from ICF!',
              ReceivedAt: '2026-12-28T16:00:00.000Z',
              IsDraft: false,
              MetadataJSON: '{}',
            },
          ]),
          LinksJSON: '[]',
          ReanchoredLinksJSON: '[]',
          TagsJSON: '[]',
          ReactionCapabilitiesJSON: JSON.stringify(
            isOutlook
              ? {
                  Supported: true,
                  AllowedEmojis: OUTLOOK_EMAIL_ALLOWED_EMOJIS,
                  SupportsRemove: true,
                  MaxPerMessagePerUser: 1,
                }
              : UNSUPPORTED_REACTION_CAPABILITIES,
          ),
        },
      } as Awaited<ReturnType<InboxGetThreadOperation['Execute']>>;
    });

    const adapter = new InboxRemoteDataAdapter(makeMockProvider());
    const workspace = await adapter.LoadWorkspaceData();
    const outlookChannel = workspace.ChannelTypes.find((c: InboxChannelTypeModel) => c.DriverClass === 'OutlookGraph');
    const gmailChannel = workspace.ChannelTypes.find((c: InboxChannelTypeModel) => c.DriverClass === 'GmailOAuth');
    expect(outlookChannel?.Capabilities.ReactionCapabilities?.AllowedEmojis).toEqual([...OUTLOOK_EMAIL_ALLOWED_EMOJIS]);
    expect(gmailChannel?.Capabilities.ReactionCapabilities?.Supported).toBe(false);

    const hydratedOutlook = await adapter.HydrateThread(workspace.Threads[0]!, workspace.Accounts, ['cheese-federation.org']);
    const hydratedGmail = await adapter.HydrateThread(workspace.Threads[1]!, workspace.Accounts, ['cheese-federation.org']);

    const host = document.createElement('div');
    document.body.appendChild(host);
    const ctrl = new MJInboxThreadDetailController({ Thread: hydratedOutlook });
    ctrl.Mount(host);

    try {
      // M365 Outlook Email renders ONLY its exact 6 allowed emojis
      const outlookButtons = Array.from(
        host.querySelectorAll<HTMLButtonElement>(`[data-testid="inbox-msg-quick-react-${MSG_OUTLOOK_ID}"] .mj-inbox-quick-react-btn`),
      );
      expect(outlookButtons.map((b) => b.textContent)).toEqual(['👍', '❤️', '🎉', '😂', '😮', '😢']);
      expect(host.querySelector(`[data-testid="inbox-reaction-more-btn-${MSG_OUTLOOK_ID}"]`)).toBeNull();

      // Gmail thread hides the reaction control completely
      ctrl.Update({ Thread: hydratedGmail });
      expect(host.querySelector(`[data-testid="inbox-msg-quick-react-${MSG_GMAIL_ID}"]`)).toBeNull();
      expect(host.querySelector(`[data-testid="inbox-msg-reactions-${MSG_GMAIL_ID}"]`)).toBeNull();
    } finally {
      ctrl.Destroy();
      host.remove();
    }
  });
});
