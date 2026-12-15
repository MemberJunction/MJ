/**
 * Attachment descriptor stored in `MeetingChatMessage.AttachmentsJSON`
 * linking a persisted chat message to an `MJ: Files` row in MJStorage.
 */
export interface IMeetingChatAttachment {
    /** Foreign key ID of the `MJ: Files` record in MJStorage. */
    FileID: string;

    /** Original filename shown in the chat attachment chip. */
    FileName: string;

    /** MIME content type (e.g. `application/pdf`, `image/png`). */
    MimeType?: string;

    /** Optional file size in bytes for display. */
    SizeBytes?: number;
}
