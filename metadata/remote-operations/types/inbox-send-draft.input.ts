/** Calendar RSVP decision for `Inbox.ReplyToThread` and `Inbox.SendDraft` on Calendar threads. */
export type InboxCalendarRsvpResponseInput = 'Accept' | 'TentativelyAccept' | 'Decline';

/** Input for `Inbox.SendDraft`. */
export interface InboxSendDraftInput {
  MessageID: string;
  Subject?: string;
  BodyPlainText?: string;
  BodyHTML?: string;
  RecipientsJSON?: string;
  /**
   * Optional JSON array describing the exact final attachment set for this draft send.
   * Each entry is either `{ RetainedAttachmentID: string }` (retains a stored attachment from
   * `MetadataJSON.outboundAttachments` by ID) or a new inline attachment
   * `{ ID?: string; FileName: string; ContentType: string; ContentBase64: string }`.
   * Passing `[]` clears all attachments; omitting preserves all existing stored attachments.
   */
  AttachmentsJSON?: string;
  /** Optional updated MessageKind (`'Original' | 'Reply' | 'Reply All' | 'Forward'`) when editing a draft. */
  MessageKind?: string;
  ExpectedAudienceHash?: string;
  ExternalAcknowledged?: boolean;
  CalendarResponse?: InboxCalendarRsvpResponseInput;
}
