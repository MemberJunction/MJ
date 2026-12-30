export interface InboxGetUnifiedAvailabilityOutput {
  Success: boolean;
  ErrorMessage?: string;
  DateIso: string;
  TimeZone: string;
  Perspective: 'Owner' | 'Colleague';
  Accounts: Array<{
    ID: string;
    ProviderKey: string;
    AccountIdentifier: string;
    CalendarID: string;
    DisplayName: string;
    IncludeInFreeBusy: boolean;
    AvailabilityScope: 'Both' | 'PublicOnly' | 'OwnerOnly';
    ConflictCheckOnly: boolean;
    IsDefaultWriteTarget: boolean;
    HealthStatus: string;
    LastSyncedAtIso: string | null;
  }>;
  BusyBlocks: Array<{
    UserID: string;
    StartIso: string;
    EndIso: string;
    Status: string;
    Scope: string;
  }>;
  RecommendedSlots: Array<{
    StartIso: string;
    EndIso: string;
    DurationMinutes: number;
    Score: number;
    Label: string;
    Note: string;
  }>;
}
