export interface InboxFindMutualMeetingTimesOutput {
  Success: boolean;
  ErrorMessage?: string;
  Slots: Array<{
    StartIso: string;
    EndIso: string;
    DurationMinutes: number;
    Score: number;
    Label: string;
    Note: string;
    EligibleHostUserIDs: string[];
  }>;
}
