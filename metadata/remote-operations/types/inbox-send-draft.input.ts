/** Calendar RSVP decision for `Inbox.ReplyToThread` and `Inbox.SendDraft` on Calendar threads. */
export type InboxCalendarRsvpResponseInput = 'Accept' | 'TentativelyAccept' | 'Decline';

/** Input for `Inbox.SendDraft`. */
export interface InboxSendDraftInput {
  MessageID: string;
  Subject?: string;
  BodyPlainText?: string;
  BodyHTML?: string;
  RecipientsJSON?: string;
  ExpectedAudienceHash?: string;
  ExternalAcknowledged?: boolean;
  CalendarResponse?: InboxCalendarRsvpResponseInput;
}
