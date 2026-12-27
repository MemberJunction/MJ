import { describe, expect, it } from 'vitest';
import {
  ComputeInboxMessageFingerprint,
  ComputeInboxThreadDetailFingerprint,
  ComputeInboxThreadListFingerprint,
  ComputeInboxThreadRowFingerprint,
  ComputeInboxThreadSummaryFingerprint,
  type InboxMessageModel,
  type InboxThreadModel,
} from '../index.js';

function makeMessage(overrides: Partial<InboxMessageModel> = {}): InboxMessageModel {
  return {
    ID: '11111111-1111-1111-1111-111111111111',
    ThreadID: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
    MessageKind: 'Original',
    Direction: 'Inbound',
    SenderName: 'Elena Vance',
    SenderAddress: 'elena@memberorg.org',
    Recipients: [
      { Name: 'Claire', Address: 'claire@cheese-federation.org', Role: 'To', IsExternal: false },
    ],
    Subject: 'Q1 Renewal Contract',
    BodyPlainText: 'Please review the attached renewal contract.',
    BodyHTML: '<p>Please review the attached <b>renewal contract</b>.</p>',
    SentOrReceivedAt: '2026-12-25T10:00:00.000Z',
    IsExternalAudience: true,
    Attachments: [
      {
        ID: 'att-1',
        FileName: 'renewal.pdf',
        ContentType: 'application/pdf',
        SizeBytes: 12345,
      },
    ],
    Reactions: [
      {
        Emoji: '👍',
        ReactionType: 'like',
        Count: 1,
        Users: [{ ID: 'u-2', Name: 'Alex' }],
        ReactedByMe: false,
      },
    ],
    ...overrides,
  };
}

function makeThread(overrides: Partial<InboxThreadModel> = {}): InboxThreadModel {
  return {
    ID: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
    AccountID: 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb',
    ChannelTypeID: 'cccccccc-cccc-cccc-cccc-cccccccccccc',
    ChannelDisplayName: 'Outlook',
    ChannelDriverClass: 'OutlookGraph',
    ChannelCategory: 'FirstParty',
    ChannelShape: 'Mail',
    SourceChannelKind: 'Email',
    Subject: 'Q1 Renewal Contract',
    Snippet: 'Please review the attached renewal contract.',
    SenderName: 'Elena Vance',
    SenderAddress: 'elena@memberorg.org',
    Participants: [
      { Name: 'Elena Vance', Address: 'elena@memberorg.org', Role: 'From', IsExternal: true },
    ],
    LastActivityAt: '2026-12-25T10:00:00.000Z',
    Status: 'Open',
    IsRead: false,
    IsStarred: false,
    NeedsReply: true,
    IsExternalAudience: true,
    HasSentMessage: false,
    MessageCount: 1,
    MessagesPerHour: 1,
    MentionsCurrentUser: false,
    Tags: ['Renewals'],
    TriagePriority: 'High',
    TriageCategoryName: 'Contracts',
    TriageSummary: 'Renewal contract waiting for review.',
    PromotionState: 'None',
    EntityLinks: [],
    Messages: [makeMessage()],
    IsHydrated: true,
    HydrationError: null,
    ...overrides,
  };
}

describe('Inbox L0 Fingerprinting Engine', () => {
  describe('ComputeInboxThreadRowFingerprint', () => {
    it('returns identical fingerprints for structurally equal clones and UUID casing differences', () => {
      const a = makeThread();
      const b = makeThread({
        ID: a.ID.toUpperCase(),
        AccountID: a.AccountID.toUpperCase(),
      });
      expect(ComputeInboxThreadRowFingerprint(a)).toBe(ComputeInboxThreadRowFingerprint(b));
    });

    it('detects changes to every row-rendered field', () => {
      const base = makeThread();
      const baseFp = ComputeInboxThreadRowFingerprint(base);

      expect(ComputeInboxThreadRowFingerprint(makeThread({ Subject: 'Updated Subject' }))).not.toBe(baseFp);
      expect(ComputeInboxThreadRowFingerprint(makeThread({ Snippet: 'Updated snippet' }))).not.toBe(baseFp);
      expect(ComputeInboxThreadRowFingerprint(makeThread({ IsRead: true }))).not.toBe(baseFp);
      expect(ComputeInboxThreadRowFingerprint(makeThread({ SenderName: 'Other Sender' }))).not.toBe(baseFp);
      expect(ComputeInboxThreadRowFingerprint(makeThread({ LastActivityAt: '2026-12-25T11:00:00.000Z' }))).not.toBe(baseFp);
      expect(ComputeInboxThreadRowFingerprint(makeThread({ TriagePriority: 'Urgent' }))).not.toBe(baseFp);
      expect(ComputeInboxThreadRowFingerprint(makeThread({ Tags: ['Renewals', 'VIP'] }))).not.toBe(baseFp);
      expect(ComputeInboxThreadRowFingerprint(makeThread({ IsExternalAudience: false }))).not.toBe(baseFp);
    });
  });

  describe('ComputeInboxMessageFingerprint & ComputeInboxThreadDetailFingerprint', () => {
    it('returns __null__ for null thread and stable values for cloned hydrated threads', () => {
      expect(ComputeInboxThreadDetailFingerprint(null)).toBe('__null__');
      const a = makeThread();
      const b = makeThread({ Messages: [makeMessage()] });
      expect(ComputeInboxThreadDetailFingerprint(a)).toBe(ComputeInboxThreadDetailFingerprint(b));
    });

    it('detects message body, reaction, attachment, and outbox changes', () => {
      const base = makeMessage();
      const baseFp = ComputeInboxMessageFingerprint(base);

      expect(ComputeInboxMessageFingerprint(makeMessage({ BodyHTML: '<p>Changed HTML</p>' }))).not.toBe(baseFp);
      expect(ComputeInboxMessageFingerprint(makeMessage({ BodyPlainText: 'Changed plain text' }))).not.toBe(baseFp);
      expect(ComputeInboxMessageFingerprint(makeMessage({ OutboxState: 'Sent' }))).not.toBe(baseFp);
      expect(
        ComputeInboxMessageFingerprint(
          makeMessage({
            Reactions: [
              { Emoji: '👍', ReactionType: 'like', Count: 2, Users: [{ Name: 'Alex' }, { Name: 'You' }], ReactedByMe: true },
            ],
          }),
        ),
      ).not.toBe(baseFp);
      expect(ComputeInboxMessageFingerprint(makeMessage({ Attachments: [] }))).not.toBe(baseFp);
    });

    it('detects thread summary metadata, triage, hydration error, and entity link updates', () => {
      const base = makeThread();
      const baseSummaryFp = ComputeInboxThreadSummaryFingerprint(base);

      expect(ComputeInboxThreadSummaryFingerprint(makeThread({ IsStarred: true }))).not.toBe(baseSummaryFp);
      expect(ComputeInboxThreadSummaryFingerprint(makeThread({ Status: 'Archived' }))).not.toBe(baseSummaryFp);
      expect(ComputeInboxThreadSummaryFingerprint(makeThread({ TriageSummary: 'New summary' }))).not.toBe(baseSummaryFp);
      expect(ComputeInboxThreadSummaryFingerprint(makeThread({ HydrationError: 'Network timeout' }))).not.toBe(baseSummaryFp);
      expect(
        ComputeInboxThreadSummaryFingerprint(
          makeThread({
            EntityLinks: [
              {
                ID: 'link-1',
                ThreadID: base.ID,
                EntityID: 'ent-1',
                EntityName: 'Contacts',
                RecordID: 'rec-1',
                DisplayName: 'Elena Vance',
                MatchedText: 'Elena Vance',
                State: 'Confirmed',
              },
            ],
          }),
        ),
      ).not.toBe(baseSummaryFp);
    });
  });

  describe('ComputeInboxThreadListFingerprint', () => {
    it('stays equal for identical cloned thread lists and changes on add, remove, reorder, or total count change', () => {
      const t1 = makeThread({ ID: 'thread-1' });
      const t2 = makeThread({ ID: 'thread-2', Subject: 'Second Thread' });

      const base = ComputeInboxThreadListFingerprint([t1, t2], 2);
      expect(ComputeInboxThreadListFingerprint([makeThread({ ID: 'thread-1' }), makeThread({ ID: 'thread-2', Subject: 'Second Thread' })], 2)).toBe(base);

      expect(ComputeInboxThreadListFingerprint([t1, t2], 3)).not.toBe(base);
      expect(ComputeInboxThreadListFingerprint([t2, t1], 2)).not.toBe(base);
      expect(ComputeInboxThreadListFingerprint([t1], 1)).not.toBe(base);
    });
  });
});
