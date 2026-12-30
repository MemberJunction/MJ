export interface InboxSaveCalendarAvailabilityAccountInput {
  ID?: string;
  ProviderKey: 'MSGraph' | 'Google' | 'CalDAV' | 'LocalJson';
  AccountIdentifier: string;
  CalendarID?: string;
  DisplayName: string;
  IncludeInFreeBusy: boolean;
  AvailabilityScope: 'Both' | 'PublicOnly' | 'OwnerOnly';
  ConflictCheckOnly?: boolean;
  IsDefaultWriteTarget?: boolean;
  BlockTentative?: boolean;
  ShadowSyncConfigJSON?: string | null;
}
