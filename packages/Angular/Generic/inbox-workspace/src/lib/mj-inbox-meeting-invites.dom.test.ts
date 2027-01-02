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
import {
  CreateFailClosedGovernancePolicy,
  type InboxMeetingInviteModel,
} from '@memberjunction/inbox-core';
import { MJInboxWorkspaceController } from '@memberjunction/inbox-core/dom';
import { InboxRemoteDataAdapter, ScrubRevokedThreadState } from './inbox-remote-adapter.js';

const CT_OUTLOOK_ID = '99999999-1111-4111-8111-111111111111';
const ACCT_OUTLOOK_ID = '88888888-1111-4111-8111-111111111111';
const THR_INVITE_ID = '77777777-1111-4111-8111-111111111111';
const MSG_INVITE_ID = '66666666-1111-4111-8111-111111111111';

function makeMockProvider(): IMetadataProvider {
  return {
    CurrentUser: { ID: 'user-claire', Name: 'Claire Dubois', Email: 'claire@cheese-federation.org' },
    EntityByName: () => undefined,
    RunView: async () => ({ Success: true, Results: [] }),
  } as unknown as IMetadataProvider;
}

describe('InboxRemoteDataAdapter MeetingInvite hydration, RSVP & revocation scrubbing', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('hydrates MetadataJSON.meetingInvite from Inbox.GetThread, submits Inbox.RespondToMeetingInvite, and scrubs on revocation', async () => {
    const invite: InboxMeetingInviteModel = {
      EventID: 'AAMk-evt-icf-300',
      UID: 'uid-icf-300@cheese-federation.org',
      Title: 'ICF Alpine Cellar Audit',
      StartISO: '2026-12-29T20:00:00.000Z',
      EndISO: '2026-12-29T21:00:00.000Z',
      Location: 'Geneva Cellar Suite',
      JoinUrl: 'https://teams.microsoft.com/l/meetup-join/icf-audit',
      JoinProvider: 'Teams',
      Organizer: { Name: 'Marco Bellini', Email: 'marco@cheese-federation.org' },
      Attendees: [
        { Name: 'Claire Dubois', Email: 'claire@cheese-federation.org', Type: 'Required', ResponseStatus: 'NotResponded' },
      ],
      MyResponseStatus: 'NotResponded',
      MeetingMessageType: 'Request',
      CanRespond: true,
    };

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
            CapabilitiesJSON: JSON.stringify({ Shape: 'Mail', SupportsRichHtml: true, SupportsThreads: true }),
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
        ]),
        ConnectedAccountsJSON: '[]',
      },
    } as Awaited<ReturnType<InboxListChannelsOperation['Execute']>>);

    vi.spyOn(InboxListThreadsOperation.prototype, 'Execute').mockResolvedValue({
      Success: true,
      Output: {
        ThreadsJSON: JSON.stringify([
          {
            ID: THR_INVITE_ID,
            AccountID: ACCT_OUTLOOK_ID,
            Subject: invite.Title,
            Snippet: 'Agenda attached.',
            Status: 'Open',
            IsRead: false,
          },
        ]),
        ThreadSummariesJSON: JSON.stringify([
          {
            ThreadID: THR_INVITE_ID,
            SenderName: 'Marco Bellini',
            SenderAddress: 'marco@cheese-federation.org',
            Participants: [],
            HasSentMessage: false,
            MessagesPerHour: 1,
            MentionsCurrentUser: false,
            Tags: [],
            MeetingInvite: invite,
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
          ID: THR_INVITE_ID,
          AccountID: ACCT_OUTLOOK_ID,
          Subject: invite.Title,
          Snippet: 'Agenda attached.',
          Status: 'Open',
          IsRead: false,
        }),
        MessagesJSON: JSON.stringify([
          {
            ID: MSG_INVITE_ID,
            ThreadID: THR_INVITE_ID,
            Direction: 'Inbound',
            MessageKind: 'Original',
            SenderName: 'Marco Bellini',
            SenderAddress: 'marco@cheese-federation.org',
            RecipientsJSON: '[]',
            Subject: invite.Title,
            BodyPlainText: 'Agenda attached.',
            MetadataJSON: JSON.stringify({ meetingInvite: invite }),
            ReceivedAt: '2026-12-28T16:00:00.000Z',
            IsDraft: false,
            OutboxState: 'None',
          },
        ]),
        LinksJSON: '[]',
        ReanchoredLinksJSON: '[]',
        TagsJSON: '[]',
      },
    } as Awaited<ReturnType<InboxGetThreadOperation['Execute']>>);

    const adapter = new InboxRemoteDataAdapter(makeMockProvider());
    const data = await adapter.LoadWorkspaceData({ View: 'inbox', Limit: 20 });
    expect(data.Threads[0]?.MeetingInvite?.Title).toBe('ICF Alpine Cellar Audit');

    const hydrated = await adapter.HydrateThread(data.Threads[0]!, data.Accounts, ['cheese-federation.org']);
    expect(hydrated.Messages[0]?.MeetingInvite?.JoinProvider).toBe('Teams');
    expect(hydrated.Messages[0]?.MeetingInvite?.CanRespond).toBe(true);

    // Verify RSVP client remote operation wiring
    const acceptedInvite: InboxMeetingInviteModel = {
      ...invite,
      MyResponseStatus: 'Accepted',
      Attendees: [{ ...invite.Attendees[0]!, ResponseStatus: 'Accepted' }],
    };
    const rsvpExecSpy = vi
      .spyOn(BaseRemotableOperation.prototype, 'Execute')
      .mockResolvedValue({
        Success: true,
        Output: {
          Success: true,
          MessageID: MSG_INVITE_ID,
          MeetingInviteJSON: JSON.stringify(acceptedInvite),
          PropagatedToSource: true,
        },
      } satisfies Awaited<ReturnType<BaseRemotableOperation['Execute']>>);

    const host = document.createElement('div');
    document.body.appendChild(host);
    const ws = new MJInboxWorkspaceController({
      Data: { ...data, Threads: [hydrated] },
      Callbacks: {
        OnRespondToMeetingInvite: (req) =>
          adapter.RespondToMeetingInvite(req.MessageID, req.Response, req.Comment),
      },
      CurrentUserAddress: 'claire@cheese-federation.org',
    });
    ws.Mount(host);

    try {
      const acceptBtn = host.querySelector<HTMLButtonElement>(
        `[data-testid="inbox-meeting-rsvp-accept-${MSG_INVITE_ID}"]`,
      );
      expect(acceptBtn).not.toBeNull();
      acceptBtn!.click();
      await new Promise((r) => setTimeout(r, 0));

      expect(rsvpExecSpy).toHaveBeenCalledTimes(1);
      expect(
        host.querySelector(`[data-testid="inbox-meeting-status-${MSG_INVITE_ID}"]`)?.textContent,
      ).toBe('Accepted');
      expect(
        host.querySelector(`[data-testid="inbox-thread-meeting-preview-${THR_INVITE_ID}"]`)?.textContent,
      ).toContain('Accepted');

      // Revocation scrubbing clears MeetingInvite cleanly
      const scrubbed = ScrubRevokedThreadState(hydrated);
      expect(scrubbed.MeetingInvite).toBeNull();
    } finally {
      ws.Destroy();
      host.remove();
    }
  });

  it('renders Meeting Response card without conflict check, Propose New Time, RSVP bar, or bogus responder-as-organizer', async () => {
    const responseInvite: InboxMeetingInviteModel = {
      EventID: 'AAMk-evt-setup-call',
      UID: 'uid-setup-call@example.com',
      Title: 'Accepted: Chief of Staff and MJ Inbox - First Testing Group - Setup Call',
      StartISO: '2026-12-29T20:00:00.000Z',
      EndISO: '2026-12-29T20:30:00.000Z',
      Organizer: { Name: 'Shankar Sundarajan', Email: 'shankar@example.com' }, // legacy polluted row
      Attendees: [],
      MyResponseStatus: 'Organizer',
      MeetingMessageType: 'Response',
      CanRespond: false,
    };

    const onCheckInviteConflicts = vi.fn(async () => ({
      CheckedSourceCount: 1,
      Result: {
        CheckedAtIso: '2026-12-28T16:00:00.000Z',
        IsComplete: true,
        UncheckedSources: [],
        Conflicts: [
          {
            SourceID: 'acct-1::primary',
            SourceLabel: 'Outlook',
            StartIso: responseInvite.StartISO,
            EndIso: responseInvite.EndISO,
            Status: 'busy' as const,
            Subject: 'Chief of Staff and MJ Inbox - First Testing Group - Setup Call',
          },
        ],
        TentativeWarnings: [],
        TimelineBlocks: [],
        SuggestedSlots: [
          {
            StartIso: '2026-12-29T21:00:00.000Z',
            EndIso: '2026-12-29T21:30:00.000Z',
            DurationMinutes: 30,
            Label: 'Tue, Dec 29, 3:00 – 3:30 PM',
            AllSourcesFree: true,
          },
        ],
      },
    }));

    const host = document.createElement('div');
    document.body.appendChild(host);
    const ws = new MJInboxWorkspaceController({
      Data: {
        ChannelTypes: [],
        Accounts: [],
        Threads: [
          {
            ID: THR_INVITE_ID,
            AccountID: ACCT_OUTLOOK_ID,
            ChannelTypeID: CT_OUTLOOK_ID,
            ChannelDisplayName: 'Outlook',
            ChannelDriverClass: 'OutlookGraph',
            ChannelCategory: 'FirstParty',
            ChannelShape: 'Mail',
            SourceChannelKind: 'Email',
            Subject: 'Accepted: Chief of Staff and MJ Inbox - First Testing Group - Setup Call',
            Snippet: 'Shankar Sundarajan has accepted this invitation.',
            SenderName: 'Shankar Sundarajan',
            SenderAddress: 'shankar@example.com',
            Participants: [],
            LastActivityAt: '2026-12-28T16:00:00.000Z',
            Status: 'Open',
            IsRead: false,
            IsStarred: false,
            NeedsReply: false,
            IsExternalAudience: false,
            HasSentMessage: false,
            MessageCount: 1,
            MessagesPerHour: 1,
            MentionsCurrentUser: false,
            Tags: [],
            EntityLinks: [],
            MeetingInvite: responseInvite,
            IsHydrated: true,
            Messages: [
              {
                ID: MSG_INVITE_ID,
                ThreadID: THR_INVITE_ID,
                MessageKind: 'Original',
                Direction: 'Inbound',
                SourceChannelKind: 'Email',
                SenderName: 'Shankar Sundarajan',
                SenderAddress: 'shankar@example.com',
                Recipients: [],
                Subject: 'Accepted: Chief of Staff and MJ Inbox - First Testing Group - Setup Call',
                BodyPlainText: 'Shankar Sundarajan has accepted this invitation.',
                SentOrReceivedAt: '2026-12-28T16:00:00.000Z',
                IsExternalAudience: false,
                MeetingInvite: responseInvite,
              },
            ],
          },
        ],
        MessagesByThread: {},
        EntityLinksByThread: {},
        Rules: [],
        PromotionSinks: [],
        PromotionTargets: [],
        RecipientCandidates: [],
        TriagePromptOptions: [],
        DraftPromptOptions: [],
        SlotContributions: [],
        Governance: { EffectivePolicy: CreateFailClosedGovernancePolicy(), LockedByTier: {}, AppliedPolicyIDs: [] },
      },
      Callbacks: {
        OnCheckInviteConflicts: onCheckInviteConflicts,
      },
      CurrentUserAddress: 'amith@example.com',
    });
    ws.Mount(host);
    await new Promise((r) => setTimeout(r, 0));

    try {
      expect(onCheckInviteConflicts).not.toHaveBeenCalled();
      expect(host.querySelector(`[data-testid="inbox-meeting-conflict-${MSG_INVITE_ID}"]`)).toBeNull();
      expect(host.querySelector(`[data-testid="inbox-meeting-propose-${MSG_INVITE_ID}"]`)).toBeNull();
      expect(host.querySelector(`[data-testid="inbox-meeting-rsvp-bar-${MSG_INVITE_ID}"]`)).toBeNull();
      expect(host.querySelector(`[data-testid="inbox-meeting-status-${MSG_INVITE_ID}"]`)?.textContent).toBe(
        'Accepted by Shankar Sundarajan',
      );
      expect(host.querySelector(`[data-testid="inbox-meeting-organizer-${MSG_INVITE_ID}"]`)).toBeNull();
      expect(host.querySelector(`[data-testid="inbox-meeting-responder-${MSG_INVITE_ID}"]`)?.textContent).toContain(
        'Response from Shankar Sundarajan',
      );
      expect(host.textContent).not.toContain('Organizer: Shankar Sundarajan');
    } finally {
      ws.Destroy();
      host.remove();
    }
  });
});
