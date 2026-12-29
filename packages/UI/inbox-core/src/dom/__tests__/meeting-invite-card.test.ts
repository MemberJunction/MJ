/**
 * @vitest-environment jsdom
 */
import { describe, it, expect, vi } from 'vitest';
import {
  ApplyOptimisticMeetingRsvp,
  type InboxMeetingInviteModel,
  type InboxRespondToMeetingInviteRequest,
  type InboxRespondToMeetingInviteResult,
  type InboxThreadModel,
} from '../../index.js';
import { MJInboxThreadDetailController } from '../thread-detail.controller.js';
import { MJInboxThreadListController } from '../thread-list.controller.js';

function makeInvite(overrides: Partial<InboxMeetingInviteModel> = {}): InboxMeetingInviteModel {
  return {
    EventID: 'evt-icf-200',
    UID: 'uid-icf-200@cheese-federation.org',
    Title: 'ICF Annual Comté Quality Summit',
    StartISO: '2026-12-29T20:00:00.000Z',
    EndISO: '2026-12-29T21:00:00.000Z',
    TimeZone: 'America/Chicago',
    RecurrenceSummary: 'Every Tuesday',
    Location: 'Geneva Cellar Conference Suite',
    JoinUrl: 'https://teams.microsoft.com/l/meetup-join/icf-summit-2026',
    JoinProvider: 'Teams',
    Organizer: { Name: 'Marco Bellini', Email: 'marco@cheese-federation.org' },
    Attendees: [
      { Name: 'Claire Dubois', Email: 'claire@cheese-federation.org', Type: 'Required', ResponseStatus: 'NotResponded' },
      { Name: 'Henrik Lindqvist', Email: 'henrik@nordic-dairy.example', Type: 'Required', ResponseStatus: 'Accepted' },
      { Name: 'Sofia Rossi', Email: 'sofia@parma-guild.example', Type: 'Optional', ResponseStatus: 'Tentative' },
    ],
    MyResponseStatus: 'NotResponded',
    MeetingMessageType: 'Request',
    CanRespond: true,
    ...overrides,
  };
}

function makeInviteThread(invite: InboxMeetingInviteModel): InboxThreadModel {
  return {
    ID: 'thr-icf-invite-1',
    AccountID: 'acct-icf-outlook',
    ChannelTypeID: 'ct-outlook',
    ChannelDisplayName: 'Outlook',
    ChannelDriverClass: 'OutlookGraph',
    ChannelCategory: 'FirstParty',
    ChannelShape: 'Mail',
    SourceChannelKind: 'Email',
    Subject: invite.Title,
    Snippet: 'Please review the tasting rubric before Tuesday.',
    SenderName: 'Marco Bellini',
    SenderAddress: 'marco@cheese-federation.org',
    Participants: [
      { Name: 'Marco Bellini', Address: 'marco@cheese-federation.org', Role: 'From', IsExternal: false },
      { Name: 'Claire Dubois', Address: 'claire@cheese-federation.org', Role: 'To', IsExternal: false, IsSelf: true },
    ],
    LastActivityAt: '2026-12-28T15:30:00.000Z',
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
    MeetingInvite: invite,
    IsHydrated: true,
    Messages: [
      {
        ID: 'msg-icf-invite-1',
        ThreadID: 'thr-icf-invite-1',
        MessageKind: 'Original',
        Direction: 'Inbound',
        SourceChannelKind: 'Email',
        SenderName: 'Marco Bellini',
        SenderAddress: 'marco@cheese-federation.org',
        Recipients: [{ Name: 'Claire Dubois', Address: 'claire@cheese-federation.org', Role: 'To', IsExternal: false }],
        Subject: invite.Title,
        BodyPlainText: 'Please review the tasting rubric before Tuesday.',
        SentOrReceivedAt: '2026-12-28T15:30:00.000Z',
        IsExternalAudience: false,
        MeetingInvite: invite,
      },
    ],
  };
}

describe('Meeting Invite Scheduling Card & Thread Preview DOM behavior', () => {
  it('renders the full scheduling card above the message body with Join Teams button, RSVP controls, and collapsible attendees', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const invite = makeInvite();
    const ctrl = new MJInboxThreadDetailController({
      Thread: makeInviteThread(invite),
      CurrentUserAddress: 'claire@cheese-federation.org',
      OnRespondToMeetingInvite: vi.fn(async (req) => ({
        Success: true,
        MessageID: req.MessageID,
        MeetingInvite: ApplyOptimisticMeetingRsvp(invite, req.Response, 'claire@cheese-federation.org'),
      })),
    });
    ctrl.Mount(host);

    try {
      const card = host.querySelector<HTMLElement>('[data-testid="inbox-meeting-card-msg-icf-invite-1"]');
      expect(card).not.toBeNull();
      const bodyEl = host.querySelector<HTMLElement>('.mj-inbox-msg-body');
      expect(bodyEl).not.toBeNull();
      // Card sits directly above the message body
      expect(Boolean(card!.compareDocumentPosition(bodyEl!) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true);

      expect(host.querySelector('[data-testid="inbox-meeting-status-msg-icf-invite-1"]')?.textContent).toBe(
        'Meeting Invite',
      );
      expect(host.querySelector('[data-testid="inbox-meeting-recurrence-msg-icf-invite-1"]')?.textContent).toContain(
        'Every Tuesday',
      );
      expect(host.querySelector('[data-testid="inbox-meeting-location-msg-icf-invite-1"]')?.textContent).toContain(
        'Geneva Cellar Conference Suite',
      );

      const joinLink = host.querySelector<HTMLAnchorElement>('[data-testid="inbox-meeting-join-msg-icf-invite-1"]');
      expect(joinLink).not.toBeNull();
      expect(joinLink?.href).toBe('https://teams.microsoft.com/l/meetup-join/icf-summit-2026');
      expect(joinLink?.textContent).toContain('Join Teams Meeting');
      expect(joinLink?.rel).toBe('noopener noreferrer');

      const details = host.querySelector<HTMLDetailsElement>('[data-testid="inbox-meeting-attendees-msg-icf-invite-1"]');
      expect(details).not.toBeNull();
      expect(details?.open).toBe(false);
      expect(
        host.querySelector('[data-testid="inbox-meeting-attendees-toggle-msg-icf-invite-1"]')?.textContent,
      ).toContain('Organizer + 3 attendees · 1 accepted, 1 tentative, 1 awaiting reply');

      const rows = details!.querySelectorAll('.mj-inbox-meeting-attendee-row');
      expect(rows.length).toBe(4); // Organizer + 3 attendees
    } finally {
      ctrl.Destroy();
      host.remove();
    }
  });

  it('applies optimistic RSVP on Accept click, updates active button + status pill, and commits server response', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const invite = makeInvite();

    let resolveServer!: (value: InboxRespondToMeetingInviteResult) => void;
    const onRespond = vi.fn(
      (_req: InboxRespondToMeetingInviteRequest) =>
        new Promise<InboxRespondToMeetingInviteResult>((resolve) => {
          resolveServer = resolve;
        }),
    );

    const ctrl = new MJInboxThreadDetailController({
      Thread: makeInviteThread(invite),
      CurrentUserAddress: 'claire@cheese-federation.org',
      OnRespondToMeetingInvite: onRespond,
    });
    ctrl.Mount(host);

    try {
      const acceptBtn = host.querySelector<HTMLButtonElement>('[data-testid="inbox-meeting-rsvp-accept-msg-icf-invite-1"]');
      expect(acceptBtn).not.toBeNull();
      acceptBtn!.click();

      // Optimistic update visible immediately before server settles
      expect(host.querySelector('[data-testid="inbox-meeting-status-msg-icf-invite-1"]')?.textContent).toBe('Accepted');
      const pendingAcceptBtn = host.querySelector<HTMLButtonElement>(
        '[data-testid="inbox-meeting-rsvp-accept-msg-icf-invite-1"]',
      );
      expect(pendingAcceptBtn?.getAttribute('aria-pressed')).toBe('true');
      expect(pendingAcceptBtn?.disabled).toBe(true);
      expect(onRespond).toHaveBeenCalledWith({ MessageID: 'msg-icf-invite-1', Response: 'Accept' });

      resolveServer({
        Success: true,
        MessageID: 'msg-icf-invite-1',
        MeetingInvite: ApplyOptimisticMeetingRsvp(invite, 'Accept', 'claire@cheese-federation.org'),
        PropagatedToSource: true,
      });
      await Promise.resolve();
      await Promise.resolve();

      const settledAcceptBtn = host.querySelector<HTMLButtonElement>(
        '[data-testid="inbox-meeting-rsvp-accept-msg-icf-invite-1"]',
      );
      expect(settledAcceptBtn?.disabled).toBe(false);
      expect(settledAcceptBtn?.getAttribute('aria-pressed')).toBe('true');
      expect(
        host.querySelector('[data-testid="inbox-meeting-attendees-toggle-msg-icf-invite-1"]')?.textContent,
      ).toContain('2 accepted, 1 tentative');
    } finally {
      ctrl.Destroy();
      host.remove();
    }
  });

  it('rolls back optimistic RSVP and renders a dismissible error alert when the server call fails', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const invite = makeInvite();
    const onNotifyError = vi.fn();

    const ctrl = new MJInboxThreadDetailController({
      Thread: makeInviteThread(invite),
      CurrentUserAddress: 'claire@cheese-federation.org',
      OnNotifyError: onNotifyError,
      OnRespondToMeetingInvite: vi.fn(async () => ({
        Success: false,
        MessageID: 'msg-icf-invite-1',
        ErrorMessage: 'Microsoft 365 Calendars.ReadWrite scope is required.',
      })),
    });
    ctrl.Mount(host);

    try {
      const declineBtn = host.querySelector<HTMLButtonElement>(
        '[data-testid="inbox-meeting-rsvp-decline-msg-icf-invite-1"]',
      );
      declineBtn!.click();
      await new Promise((r) => setTimeout(r, 0));

      // Rolled back cleanly to original status
      expect(host.querySelector('[data-testid="inbox-meeting-status-msg-icf-invite-1"]')?.textContent).toBe(
        'Meeting Invite',
      );
      const errEl = host.querySelector<HTMLElement>('[data-testid="inbox-meeting-rsvp-error-msg-icf-invite-1"]');
      expect(errEl?.getAttribute('role')).toBe('alert');
      expect(errEl?.textContent).toContain('Calendars.ReadWrite');
      expect(onNotifyError).toHaveBeenCalledWith('Microsoft 365 Calendars.ReadWrite scope is required.');

      const dismissBtn = host.querySelector<HTMLButtonElement>(
        '[data-testid="inbox-meeting-rsvp-error-dismiss-msg-icf-invite-1"]',
      );
      dismissBtn!.click();
      expect(host.querySelector('[data-testid="inbox-meeting-rsvp-error-msg-icf-invite-1"]')).toBeNull();
    } finally {
      ctrl.Destroy();
      host.remove();
    }
  });

  it('hides RSVP bar and Join button on cancelled meetings and blocks unsafe javascript: JoinUrl', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);

    const cancelledCtrl = new MJInboxThreadDetailController({
      Thread: makeInviteThread(
        makeInvite({
          MeetingMessageType: 'Cancellation',
          CanRespond: false,
        }),
      ),
    });
    cancelledCtrl.Mount(host);

    try {
      expect(host.querySelector('[data-testid="inbox-meeting-status-msg-icf-invite-1"]')?.textContent).toBe('Cancelled');
      expect(host.querySelector('[data-testid="inbox-meeting-rsvp-bar-msg-icf-invite-1"]')).toBeNull();
      expect(host.querySelector('[data-testid="inbox-meeting-join-msg-icf-invite-1"]')).toBeNull();

      // Switch to an invite with a malicious javascript: JoinUrl — must NEVER emit an anchor
      cancelledCtrl.Update({
        Thread: makeInviteThread(
          makeInvite({
            JoinUrl: 'javascript:alert(document.cookie)',
          }),
        ),
      });
      expect(host.querySelector('[data-testid="inbox-meeting-join-msg-icf-invite-1"]')).toBeNull();
    } finally {
      cancelledCtrl.Destroy();
      host.remove();
    }
  });

  it('renders a compact scheduling preview row inside MJInboxThreadListController', () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const thread = makeInviteThread(makeInvite({ MyResponseStatus: 'Tentative' }));

    const listCtrl = new MJInboxThreadListController({
      Threads: [thread],
      ActiveView: 'inbox',
      SelectedThreadID: thread.ID,
      UnreadOnly: false,
      Density: 'comfortable',
    });
    listCtrl.Mount(host);

    try {
      const preview = host.querySelector<HTMLElement>(
        '[data-testid="inbox-thread-meeting-preview-thr-icf-invite-1"]',
      );
      expect(preview).not.toBeNull();
      expect(preview?.dataset['tone']).toBe('tentative');
      expect(preview?.textContent).toContain('Tentative');
    } finally {
      listCtrl.Destroy();
      host.remove();
    }
  });

  it('supersedes an optimistic RSVP override when newer synced data arrives on the same message', async () => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const onRespond = vi.fn(async () => ({
      Success: true,
      MessageID: 'msg-icf-invite-1',
      PropagatedToSource: true,
      MeetingInvite: makeInvite({ MyResponseStatus: 'Accepted' }),
    }));

    const ctrl = new MJInboxThreadDetailController({
      Thread: makeInviteThread(makeInvite({ MyResponseStatus: 'NotResponded' })),
      AccountAddress: 'claire@cheese-federation.org',
      OnRespondToMeetingInvite: onRespond,
    });
    ctrl.Mount(host);

    try {
      const acceptBtn = host.querySelector<HTMLButtonElement>(
        '[data-testid="inbox-meeting-rsvp-accept-msg-icf-invite-1"]',
      );
      acceptBtn!.click();
      await new Promise((r) => setTimeout(r, 0));
      expect(host.querySelector('[data-testid="inbox-meeting-status-msg-icf-invite-1"]')?.textContent).toBe('Accepted');

      // Later sync updates the message (e.g., user declined directly in Outlook)
      ctrl.Update({
        Thread: makeInviteThread(makeInvite({ MyResponseStatus: 'Declined' })),
      });
      expect(host.querySelector('[data-testid="inbox-meeting-status-msg-icf-invite-1"]')?.textContent).toBe('Declined');
    } finally {
      ctrl.Destroy();
      host.remove();
    }
  });
});
