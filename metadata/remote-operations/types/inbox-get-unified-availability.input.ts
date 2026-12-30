export interface InboxGetUnifiedAvailabilityInput {
  DateIso: string;
  TimeZone?: string;
  ParticipantUserIDs?: string[];
  Perspective?: 'Owner' | 'Colleague';
  DurationMinutes?: number;
}
