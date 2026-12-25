/** Calendar RSVP decision for `Inbox.ReplyToThread` and `Inbox.SendDraft` on Calendar threads. */
export type InboxCalendarRsvpResponseInput = 'Accept' | 'TentativelyAccept' | 'Decline';

/** Input for `Inbox.ReplyToThread`. */
export interface InboxReplyToThreadInput {
  ThreadID: string;
  MessageKind: string;
  RecipientsJSON?: string;
  Subject?: string;
  BodyPlainText: string;
  BodyHTML?: string;
  AttachmentsJSON?: string;
  ExpectedAudienceHash?: string;
  ExternalAcknowledged?: boolean;
  CalendarResponse?: InboxCalendarRsvpResponseInput;
}
