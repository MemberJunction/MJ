import { describe, expect, it } from 'vitest';
import {
  BuildChatStreamPlan,
  CHAT_CONSECUTIVE_GROUP_WINDOW_MS,
  DEFAULT_CHAT_INITIAL_VISIBLE_COUNT,
  FormatChatDateSeparator,
  FormatChatMessageTimestamp,
  IsChatMessageFromSelf,
  IsChatStreamThread,
  ParsePlainTextQuotedReply,
  type InboxMessageModel,
  type InboxParticipantModel,
} from '../index.js';

function makeMessage(overrides: Partial<InboxMessageModel> = {}): InboxMessageModel {
  return {
    ID: 'msg-1',
    ThreadID: 'thr-teams-icf',
    MessageKind: 'Original',
    Direction: 'Inbound',
    SourceChannelKind: 'Teams',
    SenderName: 'Marcus Chen',
    SenderAddress: 'marcus@cheese-federation.org',
    Recipients: [],
    Subject: 'ICF Summit Planning',
    BodyPlainText: 'Hello team!',
    BodyHTML: '<p>Hello team!</p>',
    SentOrReceivedAt: '2026-12-28T16:00:00.000Z',
    IsExternalAudience: false,
    ...overrides,
  };
}

describe('L0 Chat Stream Engine', () => {
  describe('IsChatStreamThread', () => {
    it('returns true for Teams, Slack, SMS, Chat, and Conversation channels', () => {
      expect(
        IsChatStreamThread({
          ChannelShape: 'Conversation',
          ChannelDriverClass: 'TeamsDelegatedChat',
          SourceChannelKind: 'Teams',
          ChannelDisplayName: 'Teams',
        }),
      ).toBe(true);
      expect(
        IsChatStreamThread({
          ChannelShape: 'Conversation',
          ChannelDriverClass: 'SlackWorkspace',
          SourceChannelKind: 'Slack',
          ChannelDisplayName: 'Slack',
        }),
      ).toBe(true);
      expect(
        IsChatStreamThread({
          ChannelShape: 'Conversation',
          ChannelDriverClass: 'TwilioSms',
          SourceChannelKind: 'SMS',
          ChannelDisplayName: 'SMS',
        }),
      ).toBe(true);
      expect(
        IsChatStreamThread({
          ChannelShape: 'Conversation',
          ChannelDriverClass: 'CustomChat',
          SourceChannelKind: 'Chat',
          ChannelDisplayName: 'Team Chat',
        }),
      ).toBe(true);
    });

    it('returns false for Mail and Ticket channels', () => {
      expect(
        IsChatStreamThread({
          ChannelShape: 'Mail',
          ChannelDriverClass: 'OutlookGraph',
          SourceChannelKind: 'Email',
          ChannelDisplayName: 'Outlook',
        }),
      ).toBe(false);
      expect(
        IsChatStreamThread({
          ChannelShape: 'Ticket',
          ChannelDriverClass: 'ZendeskTickets',
          SourceChannelKind: 'Ticket',
          ChannelDisplayName: 'Support Tickets',
        }),
      ).toBe(false);
    });

    it('detects explicit chat drivers (Teams/Slack) even if ChannelShape metadata lags as Mail', () => {
      expect(
        IsChatStreamThread({
          ChannelShape: 'Mail',
          ChannelDriverClass: 'SlackWorkspace',
          SourceChannelKind: 'Email',
          ChannelDisplayName: 'Slack',
        }),
      ).toBe(true);
      expect(
        IsChatStreamThread({
          ChannelShape: 'Mail',
          ChannelDriverClass: 'TeamsDelegatedChat',
          SourceChannelKind: 'Email',
          ChannelDisplayName: 'Teams',
        }),
      ).toBe(true);
    });
  });

  describe('IsChatMessageFromSelf', () => {
    const participants: InboxParticipantModel[] = [
      {
        Name: 'Claire Dubois',
        Address: 'claire@cheese-federation.org',
        ExternalUserID: 'ext-claire-001',
        IsExternal: false,
        IsSelf: true,
      },
      {
        Name: 'Marcus Chen',
        Address: 'marcus@cheese-federation.org',
        ExternalUserID: 'ext-marcus-002',
        IsExternal: false,
      },
    ];

    it('detects self via Direction=Outbound, matching currentUser/account email, or IsSelf participant', () => {
      expect(IsChatMessageFromSelf(makeMessage({ Direction: 'Outbound' }))).toBe(true);
      expect(
        IsChatMessageFromSelf(
          makeMessage({ Direction: 'Inbound', SenderAddress: 'CLAIRE@CHEESE-FEDERATION.ORG' }),
          'claire@cheese-federation.org',
        ),
      ).toBe(true);
      expect(
        IsChatMessageFromSelf(
          makeMessage({
            Direction: 'Inbound',
            SenderAddress: '00000000-0000-4000-8000-00000000c001',
            SenderExternalUserID: 'ext-claire-001',
            SenderName: 'Claire Dubois',
          }),
          null,
          null,
          participants,
        ),
      ).toBe(true);
      expect(
        IsChatMessageFromSelf(
          makeMessage({ Direction: 'Inbound', SenderAddress: 'marcus@cheese-federation.org' }),
          'claire@cheese-federation.org',
          'claire@cheese-federation.org',
          participants,
        ),
      ).toBe(false);
    });

    it('never spoofs self by display name when an authoritative email or ExternalUserID conflicts', () => {
      // Impersonator using Claire Dubois display name with a different ExternalUserID
      expect(
        IsChatMessageFromSelf(
          makeMessage({
            Direction: 'Inbound',
            SenderName: 'Claire Dubois',
            SenderAddress: '',
            SenderExternalUserID: 'ext-external-impersonator-999',
          }),
          'claire@cheese-federation.org',
          'claire@cheese-federation.org',
          participants,
        ),
      ).toBe(false);

      // Impersonator using Claire Dubois display name with a different email address
      expect(
        IsChatMessageFromSelf(
          makeMessage({
            Direction: 'Inbound',
            SenderName: 'Claire Dubois',
            SenderAddress: 'claire.other@external-example.org',
          }),
          'claire@cheese-federation.org',
          'claire@cheese-federation.org',
          participants,
        ),
      ).toBe(false);
    });
  });

  describe('BuildChatStreamPlan', () => {
    it('shows all 19 messages immediately without collapsing behind a 2-message pill, and windows larger histories cleanly', () => {
      const baseMs = Date.parse('2026-12-28T15:00:00.000Z');
      const nineteen = Array.from({ length: 19 }, (_, idx) =>
        makeMessage({
          ID: `m-${idx + 1}`,
          SentOrReceivedAt: new Date(baseMs + idx * 60_000).toISOString(),
        }),
      );

      const plan19 = BuildChatStreamPlan(nineteen, { NowMs: baseMs + 25 * 60_000 });
      expect(plan19.Items).toHaveLength(19);
      expect(plan19.HiddenEarlierCount).toBe(0);

      const thirtyFive = Array.from({ length: 35 }, (_, idx) =>
        makeMessage({
          ID: `m-${idx + 1}`,
          SentOrReceivedAt: new Date(baseMs + idx * 60_000).toISOString(),
        }),
      );
      const plan35 = BuildChatStreamPlan(thirtyFive, { NowMs: baseMs + 40 * 60_000 });
      expect(plan35.Items).toHaveLength(DEFAULT_CHAT_INITIAL_VISIBLE_COUNT);
      expect(plan35.HiddenEarlierCount).toBe(35 - DEFAULT_CHAT_INITIAL_VISIBLE_COUNT);
      expect(plan35.Items[0]!.Message.ID).toBe('m-16');
      expect(plan35.Items[plan35.Items.length - 1]!.Message.ID).toBe('m-35');
    });

    it('groups consecutive messages from the same sender within 5 minutes and splits after >5 minutes or sender switch', () => {
      const t0 = new Date(2026, 11, 28, 12, 30, 0).getTime();
      const messages = [
        makeMessage({ ID: 'm1', SenderName: 'Marcus Chen', SenderAddress: 'marcus@cheese-federation.org', SentOrReceivedAt: new Date(t0).toISOString() }),
        makeMessage({ ID: 'm2', SenderName: 'Marcus Chen', SenderAddress: 'marcus@cheese-federation.org', SentOrReceivedAt: new Date(t0 + 2 * 60_000).toISOString() }),
        makeMessage({ ID: 'm3', SenderName: 'Marcus Chen', SenderAddress: 'marcus@cheese-federation.org', SentOrReceivedAt: new Date(t0 + 2 * 60_000 + CHAT_CONSECUTIVE_GROUP_WINDOW_MS).toISOString() }),
        makeMessage({ ID: 'm4', SenderName: 'Marcus Chen', SenderAddress: 'marcus@cheese-federation.org', SentOrReceivedAt: new Date(t0 + 2 * 60_000 + CHAT_CONSECUTIVE_GROUP_WINDOW_MS + CHAT_CONSECUTIVE_GROUP_WINDOW_MS + 1000).toISOString() }),
        makeMessage({ ID: 'm5', Direction: 'Outbound', SenderName: 'Claire Dubois', SenderAddress: 'claire@cheese-federation.org', SentOrReceivedAt: new Date(t0 + 13 * 60_000).toISOString() }),
        makeMessage({ ID: 'm6', Direction: 'Outbound', SenderName: 'Claire Dubois', SenderAddress: 'claire@cheese-federation.org', SentOrReceivedAt: new Date(t0 + 14 * 60_000).toISOString() }),
      ];

      const plan = BuildChatStreamPlan(messages, {
        CurrentUserAddress: 'claire@cheese-federation.org',
        IsRead: true,
        NowMs: new Date(2026, 11, 28, 14, 0, 0).getTime(),
      });

      expect(plan.Items[0]!.IsGroupedWithPrevious).toBe(false);
      expect(plan.Items[1]!.IsGroupedWithPrevious).toBe(true); // +2m same sender
      expect(plan.Items[2]!.IsGroupedWithPrevious).toBe(true); // +5m00s exact boundary
      expect(plan.Items[3]!.IsGroupedWithPrevious).toBe(false); // +5m01s exceeds 5m window
      expect(plan.Items[4]!.IsSelf).toBe(true);
      expect(plan.Items[4]!.IsGroupedWithPrevious).toBe(false); // switched to self
      expect(plan.Items[5]!.IsSelf).toBe(true);
      expect(plan.Items[5]!.IsGroupedWithPrevious).toBe(true); // +1m consecutive self
    });

    it('emits date separators (Yesterday / Today) and places unread New divider at exact boundary without grouping across it', () => {
      const nowMs = new Date(2026, 11, 28, 15, 0, 0).getTime();
      const yday = new Date(2026, 11, 27, 16, 15, 0).toISOString();
      const today1 = new Date(2026, 11, 28, 12, 35, 0).toISOString();
      const today2 = new Date(2026, 11, 28, 12, 36, 0).toISOString();
      const today3 = new Date(2026, 11, 28, 12, 37, 0).toISOString();

      const messages = [
        makeMessage({ ID: 'm1', SentOrReceivedAt: yday }),
        makeMessage({ ID: 'm2', SentOrReceivedAt: today1 }),
        makeMessage({ ID: 'm3', SentOrReceivedAt: today2 }),
        makeMessage({ ID: 'm4', SentOrReceivedAt: today3 }),
      ];

      const plan = BuildChatStreamPlan(messages, {
        IsRead: false,
        UnreadCount: 2,
        NowMs: nowMs,
      });

      expect(plan.Items[0]!.DateSeparatorLabel).toBe('Yesterday');
      expect(plan.Items[1]!.DateSeparatorLabel).toBe('Today');
      expect(plan.Items[2]!.DateSeparatorLabel).toBeNull();
      expect(plan.Items[2]!.ShowUnreadDividerBefore).toBe(true);
      // Unread divider breaks consecutive grouping even though m2 and m3 are 1 min apart from same sender!
      expect(plan.Items[2]!.IsGroupedWithPrevious).toBe(false);
      expect(plan.Items[3]!.IsGroupedWithPrevious).toBe(true);

      // Exact timestamps never use ambiguous relative "1h"
      expect(plan.Items[1]!.ExactTimestampLabel).not.toMatch(/^\d+[mh]$/);
      expect(FormatChatDateSeparator(yday, nowMs)).toBe('Yesterday');
      expect(FormatChatDateSeparator(today1, nowMs)).toBe('Today');
      expect(FormatChatMessageTimestamp(yday, nowMs)).toContain(',');
    });

    it('omits false New divider when true unread boundary sits above the loaded window and reveals it once earlier messages load', () => {
      const baseMs = Date.parse('2026-12-28T10:00:00.000Z');
      const sixty = Array.from({ length: 60 }, (_, idx) =>
        makeMessage({
          ID: `m-${idx + 1}`,
          SentOrReceivedAt: new Date(baseMs + idx * 60_000).toISOString(),
        }),
      );

      // 45 unread messages -> true unread start is index 15 (m-16), which is ABOVE the loaded window [40..59]
      const windowed = BuildChatStreamPlan(sixty, {
        IsRead: false,
        UnreadCount: 45,
        VisibleCount: 20,
        NowMs: baseMs + 65 * 60_000,
      });
      expect(windowed.Items).toHaveLength(20);
      expect(windowed.Items.some((item) => item.ShowUnreadDividerBefore)).toBe(false);

      // Loading all 60 exposes the true boundary at index 15 (m-16)
      const full = BuildChatStreamPlan(sixty, {
        IsRead: false,
        UnreadCount: 45,
        VisibleCount: 60,
        NowMs: baseMs + 65 * 60_000,
      });
      expect(full.Items[15]!.Message.ID).toBe('m-16');
      expect(full.Items[15]!.ShowUnreadDividerBefore).toBe(true);
      expect(full.Items.filter((item) => item.ShowUnreadDividerBefore)).toHaveLength(1);
    });

    it('preserves previous day key across an invalid timestamp so same-day separators do not repeat', () => {
      const nowMs = new Date(2026, 11, 28, 15, 0, 0).getTime();
      const messages = [
        makeMessage({ ID: 'm1', SentOrReceivedAt: new Date(2026, 11, 28, 12, 0, 0).toISOString() }),
        makeMessage({ ID: 'm2', SentOrReceivedAt: 'not-a-real-date' }),
        makeMessage({ ID: 'm3', SentOrReceivedAt: new Date(2026, 11, 28, 12, 10, 0).toISOString() }),
      ];

      const plan = BuildChatStreamPlan(messages, { NowMs: nowMs, IsRead: true });
      expect(plan.Items[0]!.DateSeparatorLabel).toBe('Today');
      expect(plan.Items[1]!.DateSeparatorLabel).toBeNull();
      expect(plan.Items[2]!.DateSeparatorLabel).toBeNull();
    });
  });

  describe('ParsePlainTextQuotedReply', () => {
    it('parses quoted sender/timestamp headers and plain quote blocks cleanly', () => {
      const parsed1 = ParsePlainTextQuotedReply('On Dec 27, Marcus Chen wrote:\n> Can we lock Booth A12?');
      expect(parsed1).toEqual({
        SenderName: 'Marcus Chen',
        TimestampLabel: 'Dec 27',
        PreviewText: 'Can we lock Booth A12?',
      });

      const parsed2 = ParsePlainTextQuotedReply('> Desmond Oyelaran: Confirm keynote slides by 4 PM');
      expect(parsed2).toEqual({
        SenderName: 'Desmond Oyelaran',
        TimestampLabel: null,
        PreviewText: 'Confirm keynote slides by 4 PM',
      });
    });

    it('splits multi-comma On ... wrote: headers on the last comma and ignores non-person prefix labels', () => {
      const multiComma = ParsePlainTextQuotedReply(
        'On Mon, Dec 28, 2026 at 2:15 PM, Marcus Chen wrote:\n> Confirm tasting booth A12',
      );
      expect(multiComma).toEqual({
        SenderName: 'Marcus Chen',
        TimestampLabel: 'Mon, Dec 28, 2026 at 2:15 PM',
        PreviewText: 'Confirm tasting booth A12',
      });

      const nonPersonPrefix = ParsePlainTextQuotedReply('> Note: bring extra banners to Booth A12');
      expect(nonPersonPrefix).toEqual({
        SenderName: null,
        TimestampLabel: null,
        PreviewText: 'Note: bring extra banners to Booth A12',
      });
    });

    it('handles adversarial long whitespace headers in linear time (zero ReDoS)', () => {
      const hostile = `> On a,${' '.repeat(2500)}x\n> body text`;
      const start = performance.now();
      const parsed = ParsePlainTextQuotedReply(hostile);
      const elapsedMs = performance.now() - start;
      expect(elapsedMs).toBeLessThan(50);
      expect(parsed).not.toBeNull();
    });
  });
});
