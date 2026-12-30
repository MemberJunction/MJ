/**
 * Pure L0 Unified Scheduling, Availability Projection & Booking Models.
 * Zero framework or MJ runtime dependencies.
 */

export type SchedulingProviderKey = 'MSGraph' | 'Google' | 'CalDAV' | 'LocalJson';
export type SchedulingAvailabilityScope = 'Both' | 'PublicOnly' | 'OwnerOnly';
export type SchedulingAccountHealth = 'Healthy' | 'Stale' | 'TokenExpired' | 'Error';
export type SchedulingBusyStatus = 'Free' | 'Busy' | 'Tentative' | 'OOO' | 'Unverified';
export type SchedulingAudience = 'Owner' | 'Colleague' | 'Public';
export type SchedulingHostMode = 'OneOnOne' | 'Collective' | 'RoundRobin';
export type SchedulingDistributionPolicy = 'Balanced' | 'Weighted' | 'Priority';
export type SchedulingVerificationPolicy = 'RiskBased' | 'AlwaysVerify' | 'RequestOnly';
export type SchedulingRiskLevel = 'Low' | 'Elevated' | 'High';
export type SchedulingConsentStatus = 'Pending' | 'Accepted' | 'Revoked';

export interface SchedulingTimeInterval {
  StartMs: number;
  EndMs: number;
}

export interface SchedulingProjectedBlock extends SchedulingTimeInterval {
  Status: Exclude<SchedulingBusyStatus, 'Free'>;
  Scope: SchedulingAvailabilityScope;
  AccountID?: string;
  /** Stripped immediately for Colleague and Public audiences. */
  OwnerTitle?: string;
}

export interface SchedulingAccountModel {
  ID: string;
  ProviderKey: SchedulingProviderKey;
  AccountIdentifier: string;
  CalendarID: string;
  DisplayName: string;
  IncludeInFreeBusy: boolean;
  AvailabilityScope: SchedulingAvailabilityScope;
  ConflictCheckOnly: boolean;
  IsDefaultWriteTarget: boolean;
  BlockTentative: boolean;
  BlockWorkingElsewhere: boolean;
  HealthStatus: SchedulingAccountHealth;
  LastSyncedAtIso: string | null;
  ShadowSyncTargetName?: string | null;
  ShadowSyncEnabled?: boolean;
  AccentToken?: 'brand' | 'violet' | 'success' | 'warning';
}

export interface SchedulingWeeklyWindow {
  /** 0 = Sunday .. 6 = Saturday */
  DayOfWeek: number;
  /** HH:mm in schedule IANA timezone */
  StartTime: string;
  /** HH:mm in schedule IANA timezone */
  EndTime: string;
}

export interface SchedulingDateOverride {
  /** YYYY-MM-DD in schedule IANA timezone */
  LocalDate: string;
  Mode: 'Closed' | 'Replace';
  Windows?: Array<{ StartTime: string; EndTime: string }>;
}

export interface SchedulingWorkingSchedule {
  TimeZone: string;
  WeeklyWindows: SchedulingWeeklyWindow[];
  DateOverrides?: SchedulingDateOverride[];
  MaxBookingsPerDay?: number | null;
  MaxBookingsPerWeek?: number | null;
}

export interface SchedulingHostAvailabilityInput {
  UserID: string;
  DisplayName: string;
  ConsentStatus: SchedulingConsentStatus;
  ConsentedPolicyRevision: number | null;
  RequiredPolicyRevision: number;
  Weight: number;
  Priority: number;
  RecentConfirmedCount: number;
  ColdStartBaselineCount: number;
  Schedule: SchedulingWorkingSchedule;
  BusyBlocks: SchedulingProjectedBlock[];
  ExistingBookings: Array<{
    BookingID: string;
    StartMs: number;
    EndMs: number;
    ProtectedStartMs: number;
    ProtectedEndMs: number;
    HostLocalDate: string;
    ExternalEventID?: string | null;
    ICalUID?: string | null;
  }>;
  IsExternal?: boolean;
  HasUnverifiedSource?: boolean;
}

export interface SchedulingSlotCandidate {
  StartIso: string;
  EndIso: string;
  StartMs: number;
  EndMs: number;
  DurationMinutes: number;
  Score: number;
  Label: string;
  Note: string;
  EligibleHostUserIDs: string[];
  RecommendedHostUserID?: string;
}

export interface SchedulingDstAnchor {
  StartAtIso: string;
  EndAtIso: string;
  AnchorTimeZone: string;
  LocalStart: string;
  BookingOffsetMinutes: number;
  HostLocalDate: string;
}

export interface SchedulingParticipantLane {
  ParticipantID: string;
  DisplayName: string;
  Initials: string;
  Subtitle: string;
  IsOwner: boolean;
  IsExternal: boolean;
  AvatarTone: 'brand' | 'violet' | 'success' | 'neutral';
  Blocks: Array<{
    StartIso: string;
    EndIso: string;
    Status: Exclude<SchedulingBusyStatus, 'Free'> | 'External';
    Scope: SchedulingAvailabilityScope;
    OwnerLabel: string;
    ColleagueLabel: string;
    AccountID?: string;
  }>;
}

export interface TeamSchedulerModel {
  DateIso: string;
  TimeZone: string;
  Perspective: 'Owner' | 'Colleague';
  DurationMinutes: number;
  Accounts: SchedulingAccountModel[];
  Participants: SchedulingParticipantLane[];
  RecommendedSlots: SchedulingSlotCandidate[];
  SelectedSlotIndex: number;
  WriteTargetLabel: string;
  ShadowPreviewItems: Array<{
    SourceLabel: string;
    TargetLabel: string;
    CorrelationBadge: string;
    AccountID: string;
  }>;
  StatusMessage: string | null;
  IsDispatching?: boolean;
}

export interface BookingEventTypePublicView {
  ProfileSlug: string;
  EventSlug: string;
  Name: string;
  Description: string;
  OrganizationLabel: string;
  HostMode: SchedulingHostMode;
  HostDisplayName: string;
  HostInitials: string;
  HostRoleLabel: string;
  AllowedDurations: number[];
  DefaultDurationMinutes: number;
  BufferBeforeMinutes: number;
  BufferAfterMinutes: number;
  MinimumNoticeMinutes: number;
  RollingHorizonDays: number;
  MaxBookingsPerDay: number | null;
  LocationLabel: string;
  PoolSummaryLabel: string;
  VerificationPolicy: SchedulingVerificationPolicy;
  AllowGuests: boolean;
  MaxAdditionalGuests: number;
  LinkedFormID: string | null;
  InlineQuestions: Array<{
    Key: string;
    Label: string;
    Kind: 'text' | 'select';
    Required?: boolean;
    Options?: Array<{ Value: string; Label: string }>;
    DefaultValue?: string;
  }>;
  AvailableSlotsByDate: Record<string, string[]>;
}

export interface BookingWidgetModel {
  EventType: BookingEventTypePublicView;
  SelectedDurationMinutes: number;
  SelectedDate: string;
  InviteeTimeZone: string;
  SelectedSlotIso: string | null;
  EmbedMode: 'standalone' | 'island';
  RiskPreviewMode: 'low' | 'elevated';
  InviteeName: string;
  InviteeEmail: string;
  IntakeAnswers: Record<string, string>;
  OtpCode: string;
  HoldSecondsRemaining: number | null;
  ConfirmedReceipt: {
    BookingID: string;
    SummaryText: string;
    Revision: number;
    RescheduleUrl: string;
    CancelUrl: string;
    ConferenceLabel: string;
  } | null;
  ErrorMessage: string | null;
  IsSubmitting?: boolean;
}

export interface RiskAssessmentInput {
  VerificationPolicy: SchedulingVerificationPolicy;
  InviteeEmail: string;
  AdditionalGuestCount: number;
  RecentRequestsFromIp: number;
  TurnstileVerified: boolean;
  IsExecutiveOrBoardEvent?: boolean;
}

export interface RiskAssessmentResult {
  RiskLevel: SchedulingRiskLevel;
  RequiresOtp: boolean;
  RequiresApproval: boolean;
  DispatchMode: 'HostOnlyPlusIcsEmail' | 'OtpHoldThenPatchAttendees' | 'RequestApprovalOnly';
  Reasons: string[];
}
