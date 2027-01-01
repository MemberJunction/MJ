import type { MJUserNotificationTypeEntity } from '@memberjunction/core-entities';
import { NormalizeNotificationIconClass, SanitizeNotificationHexColor } from '@memberjunction/notifications-core';

export type NotificationChannelStatusLevel = 'ready' | 'warning' | 'unconfigured';

export type NotificationTypeDefaultPriority = MJUserNotificationTypeEntity['DefaultPriority'];

export type NotificationTypeBooleanField =
  | 'DefaultInApp'
  | 'DefaultEmail'
  | 'DefaultSMS'
  | 'DefaultMessaging'
  | 'DefaultPush'
  | 'DefaultDesktopOS'
  | 'DefaultNeedsAction';

export type NotificationTypeFilterKey =
  | 'all'
  | 'needs-action'
  | 'email'
  | 'messaging'
  | 'push'
  | 'sms'
  | 'desktop-os';

export type NotificationTestChannelKey = 'inApp' | 'email' | 'messaging' | 'push' | 'sms';

export interface NotificationEmailProviderStatus {
  Name: string;
  Status: string;
  SupportsSending: boolean;
  CredentialConfigured: boolean;
  IsSelected: boolean;
}

export interface NotificationEmailChannelStatusDTO {
  Status: NotificationChannelStatusLevel;
  ConfiguredProviderName: string;
  ConfiguredProviderSource: string;
  ConfiguredSenderID: string | null;
  FromEmail: string;
  AllowFallbackWithoutTemplate: boolean;
  AgentInboxRoutingRegistered: boolean;
  ActiveAgentInboxAccountCount: number;
  Providers: NotificationEmailProviderStatus[];
  Summary: string;
  Warnings: string[];
}

export interface NotificationChatChannelStatusDTO {
  Platform: string;
  Status: NotificationChannelStatusLevel;
  AdapterRegistered: boolean;
  ActiveAppCount: number;
  WebhookConfiguredCount: number;
  ReachableUserCount: number;
  ScopedTargetCount: number;
  Summary: string;
  Warnings: string[];
}

export interface NotificationWebPushChannelStatusDTO {
  Status: NotificationChannelStatusLevel;
  VapidConfigured: boolean;
  VapidPublicKey: string | null;
  ProviderName: string;
  ProviderActive: boolean;
  ActiveDeviceCount: number;
  Summary: string;
  Warnings: string[];
}

export interface NotificationMobilePushChannelStatusDTO {
  Status: NotificationChannelStatusLevel;
  ProviderName: string;
  ProviderActive: boolean;
  ExpoAccessTokenConfigured: boolean;
  ActiveDeviceCount: number;
  IOSDeviceCount: number;
  AndroidDeviceCount: number;
  Summary: string;
  Warnings: string[];
}

export interface NotificationSMSChannelStatusDTO {
  Status: NotificationChannelStatusLevel;
  ConfiguredProviders: string[];
  ConfiguredSource: string;
  MessageTypeName: string;
  ActiveProviders: string[];
  TwilioConfigured: boolean;
  Summary: string;
  Warnings: string[];
}

export interface NotificationAdminChannelsStatusDTO {
  AppBaseUrl: string | null;
  AppBaseUrlConfigured: boolean;
  AppBaseUrlWarning: string | null;
  MinPrivacyMode: string;
  TotalActiveUsers: number;
  Email: NotificationEmailChannelStatusDTO;
  Teams: NotificationChatChannelStatusDTO;
  Slack: NotificationChatChannelStatusDTO;
  WebPush: NotificationWebPushChannelStatusDTO;
  MobilePush: NotificationMobilePushChannelStatusDTO;
  SMS: NotificationSMSChannelStatusDTO;
}

export interface NotificationChannelTestSendResultDTO {
  Success: boolean;
  InAppNotificationID: string | null;
  EmailSent: boolean;
  MessagingSent: boolean;
  PushSent: boolean;
  PushAttempted: number;
  PushSucceeded: number;
  SMSSent: boolean;
  Errors: string[];
}

export interface NotificationTypeMatrixRow {
  ID: string;
  Name: string;
  Description: string;
  IconClass: string;
  AccentColor: string | null;
  DefaultInApp: boolean;
  DefaultEmail: boolean;
  DefaultSMS: boolean;
  DefaultMessaging: boolean;
  DefaultPush: boolean;
  DefaultDesktopOS: boolean;
  DefaultPriority: NotificationTypeDefaultPriority;
  DefaultNeedsAction: boolean;
  AllowUserPreference: boolean;
  HasEmailTemplate: boolean;
  HasSMSTemplate: boolean;
  IsSaving: boolean;
  SaveError: string | null;
  JustSaved: boolean;
}

export interface AgentInboxSenderOption {
  ID: string;
  DisplayLabel: string;
  AddressOrHandle: string;
}

export interface ChannelReadinessSummary {
  ReadyCount: number;
  WarningCount: number;
  UnconfiguredCount: number;
  TotalChannels: number;
}

export const NOTIFICATION_PRIORITIES: readonly NotificationTypeDefaultPriority[] = ['Low', 'Normal', 'High'];

const VAPID_PREVIEW_EDGE_CHARS = 12; // Characters kept on each edge when compacting a VAPID public key preview
const VAPID_MIN_COMPACT_LENGTH = 28; // Minimum length before truncating a VAPID public key for card display

export const GET_NOTIFICATION_ADMIN_CHANNELS_STATUS_QUERY = `
  query GetNotificationAdminChannelsStatus {
    GetNotificationAdminChannelsStatus {
      AppBaseUrl
      AppBaseUrlConfigured
      AppBaseUrlWarning
      MinPrivacyMode
      TotalActiveUsers
      Email {
        Status
        ConfiguredProviderName
        ConfiguredProviderSource
        ConfiguredSenderID
        FromEmail
        AllowFallbackWithoutTemplate
        AgentInboxRoutingRegistered
        ActiveAgentInboxAccountCount
        Providers {
          Name
          Status
          SupportsSending
          CredentialConfigured
          IsSelected
        }
        Summary
        Warnings
      }
      Teams {
        Platform
        Status
        AdapterRegistered
        ActiveAppCount
        WebhookConfiguredCount
        ReachableUserCount
        ScopedTargetCount
        Summary
        Warnings
      }
      Slack {
        Platform
        Status
        AdapterRegistered
        ActiveAppCount
        WebhookConfiguredCount
        ReachableUserCount
        ScopedTargetCount
        Summary
        Warnings
      }
      WebPush {
        Status
        VapidConfigured
        VapidPublicKey
        ProviderName
        ProviderActive
        ActiveDeviceCount
        Summary
        Warnings
      }
      MobilePush {
        Status
        ProviderName
        ProviderActive
        ExpoAccessTokenConfigured
        ActiveDeviceCount
        IOSDeviceCount
        AndroidDeviceCount
        Summary
        Warnings
      }
      SMS {
        Status
        ConfiguredProviders
        ConfiguredSource
        MessageTypeName
        ActiveProviders
        TwilioConfigured
        Summary
        Warnings
      }
    }
  }
`;

export const SEND_NOTIFICATION_CHANNEL_TEST_MUTATION = `
  mutation SendNotificationChannelTest($input: NotificationChannelTestSendInput!) {
    SendNotificationChannelTest(Input: $input) {
      Success
      InAppNotificationID
      EmailSent
      MessagingSent
      PushSent
      PushAttempted
      PushSucceeded
      SMSSent
      Errors
    }
  }
`;

/** Maps a raw `MJ: User Notification Types` row into a normalized UI matrix row. */
export function MapNotificationTypeToMatrixRow(raw: {
  ID?: string | null;
  Name?: string | null;
  Description?: string | null;
  Icon?: string | null;
  Color?: string | null;
  DefaultInApp?: boolean | null;
  DefaultEmail?: boolean | null;
  DefaultSMS?: boolean | null;
  DefaultMessaging?: boolean | null;
  DefaultPush?: boolean | null;
  DefaultDesktopOS?: boolean | null;
  DefaultPriority?: NotificationTypeDefaultPriority | null;
  DefaultNeedsAction?: boolean | null;
  AllowUserPreference?: boolean | null;
  EmailTemplateID?: string | null;
  SMSTemplateID?: string | null;
}): NotificationTypeMatrixRow {
  return {
    ID: raw.ID ?? '',
    Name: raw.Name ?? '',
    Description: raw.Description ?? '',
    IconClass: NormalizeNotificationIconClass(raw.Icon),
    AccentColor: SanitizeNotificationHexColor(raw.Color),
    DefaultInApp: raw.DefaultInApp !== false,
    DefaultEmail: Boolean(raw.DefaultEmail),
    DefaultSMS: Boolean(raw.DefaultSMS),
    DefaultMessaging: Boolean(raw.DefaultMessaging),
    DefaultPush: Boolean(raw.DefaultPush),
    DefaultDesktopOS: Boolean(raw.DefaultDesktopOS),
    DefaultPriority: NormalizeTypePriority(raw.DefaultPriority),
    DefaultNeedsAction: Boolean(raw.DefaultNeedsAction),
    AllowUserPreference: raw.AllowUserPreference !== false,
    HasEmailTemplate: Boolean(raw.EmailTemplateID),
    HasSMSTemplate: Boolean(raw.SMSTemplateID),
    IsSaving: false,
    SaveError: null,
    JustSaved: false,
  };
}

/** Normalizes any priority value onto the generated entity value list. */
export function NormalizeTypePriority(
  value: NotificationTypeDefaultPriority | string | null | undefined,
): NotificationTypeDefaultPriority {
  if (value === 'High' || value === 'Low' || value === 'Normal') {
    return value;
  }
  return 'Normal';
}

/** Summarizes how many of the 6 outbound notification channels are ready, warning, or unconfigured. */
export function ComputeChannelReadinessSummary(
  status: NotificationAdminChannelsStatusDTO | null,
): ChannelReadinessSummary {
  if (!status) {
    return { ReadyCount: 0, WarningCount: 0, UnconfiguredCount: 0, TotalChannels: 6 };
  }
  const levels: NotificationChannelStatusLevel[] = [
    status.Email.Status,
    status.Teams.Status,
    status.Slack.Status,
    status.WebPush.Status,
    status.MobilePush.Status,
    status.SMS.Status,
  ];
  let ready = 0;
  let warning = 0;
  let unconfigured = 0;
  for (const level of levels) {
    if (level === 'ready') ready++;
    else if (level === 'warning') warning++;
    else unconfigured++;
  }
  return {
    ReadyCount: ready,
    WarningCount: warning,
    UnconfiguredCount: unconfigured,
    TotalChannels: levels.length,
  };
}

/** Human-readable status pill label for an outbound channel readiness level. */
export function BuildChannelBadgeLabel(status: NotificationChannelStatusLevel): string {
  switch (status) {
    case 'ready':
      return 'Ready';
    case 'warning':
      return 'Needs Attention';
    case 'unconfigured':
    default:
      return 'Not Configured';
  }
}

/** Compact display string for a public VAPID key without mutating the full copyable key. */
export function FormatVapidKeyPreview(publicKey: string | null | undefined): string {
  const trimmed = (publicKey ?? '').trim();
  if (!trimmed) {
    return 'Not configured';
  }
  if (trimmed.length < VAPID_MIN_COMPACT_LENGTH) {
    return trimmed;
  }
  return `${trimmed.slice(0, VAPID_PREVIEW_EDGE_CHARS)}...${trimmed.slice(-VAPID_PREVIEW_EDGE_CHARS)}`;
}

/** Filters notification type rows by free-text search and quick channel/action filter chip. */
export function FilterNotificationTypeRows(
  rows: readonly NotificationTypeMatrixRow[],
  searchText: string,
  filterKey: NotificationTypeFilterKey,
): NotificationTypeMatrixRow[] {
  const needle = searchText.trim().toLowerCase();
  return rows.filter((row) => {
    if (needle) {
      const hay = `${row.Name} ${row.Description}`.toLowerCase();
      if (!hay.includes(needle)) {
        return false;
      }
    }
    switch (filterKey) {
      case 'needs-action':
        return row.DefaultNeedsAction;
      case 'email':
        return row.DefaultEmail;
      case 'messaging':
        return row.DefaultMessaging;
      case 'push':
        return row.DefaultPush;
      case 'sms':
        return row.DefaultSMS;
      case 'desktop-os':
        return row.DefaultDesktopOS;
      case 'all':
      default:
        return true;
    }
  });
}

/** Applies a strongly-typed default field update onto an `MJUserNotificationTypeEntity`. */
export function ApplyTypeDefaultFieldUpdate(
  entity: MJUserNotificationTypeEntity,
  field: NotificationTypeBooleanField,
  value: boolean,
): void {
  switch (field) {
    case 'DefaultInApp':
      entity.DefaultInApp = value;
      break;
    case 'DefaultEmail':
      entity.DefaultEmail = value;
      break;
    case 'DefaultSMS':
      entity.DefaultSMS = value;
      break;
    case 'DefaultMessaging':
      entity.DefaultMessaging = value;
      break;
    case 'DefaultPush':
      entity.DefaultPush = value;
      break;
    case 'DefaultDesktopOS':
      entity.DefaultDesktopOS = value;
      break;
    case 'DefaultNeedsAction':
      entity.DefaultNeedsAction = value;
      break;
  }
}
