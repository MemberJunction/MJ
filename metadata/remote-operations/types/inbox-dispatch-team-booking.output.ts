export interface InboxDispatchTeamBookingOutput {
  Success: boolean;
  ErrorMessage?: string;
  BookingID?: string;
  ExternalEventID?: string | null;
  ConferenceURL?: string | null;
  Status?: string;
  Revision?: number;
}
