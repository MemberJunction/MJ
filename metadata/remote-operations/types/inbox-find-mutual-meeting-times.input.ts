export interface InboxFindMutualMeetingTimesInput {
  ParticipantUserIDs: string[];
  ExternalEmails?: string[];
  StartIso: string;
  EndIso: string;
  DurationMinutes: number;
  BufferMinutes?: number;
  TimeZone?: string;
}
