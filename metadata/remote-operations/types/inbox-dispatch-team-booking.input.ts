export interface InboxDispatchTeamBookingInput {
  Title: string;
  StartIso: string;
  DurationMinutes: number;
  InviteeName: string;
  InviteeEmail: string;
  HostUserIDs?: string[];
  TimeZone?: string;
  WriteAvailabilityAccountID?: string;
  LocationMode?: string;
  OperationKey?: string;
}
