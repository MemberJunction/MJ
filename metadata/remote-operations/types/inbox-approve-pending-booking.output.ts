export interface InboxApprovePendingBookingOutput {
  Success: boolean;
  ErrorCode?: string;
  ErrorMessage?: string;
  BookingID?: string;
  Status?: string;
  Revision?: number;
  ExternalEventID?: string | null;
  ConferenceURL?: string | null;
}
