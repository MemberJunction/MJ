import { RunView, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import {
  BuildSMSProviderChain,
  NotificationEngine,
  ResolveAppBaseUrl,
  SMS_BASE_MESSAGE_TYPE,
} from '@memberjunction/notifications';
import { CommunicationEngine } from '@memberjunction/communication-engine';
import { UUIDSet, UUIDsEqual } from '@memberjunction/global';

export type NotificationChannelReadiness = 'ready' | 'warning' | 'unconfigured';

export interface EmailProviderDiagnosticSnapshot {
  Name: string;
  Status: string;
  SupportsSending: boolean;
  CredentialConfigured: boolean;
  IsSelected: boolean;
}

export interface EmailChannelStatusSnapshot {
  Status: NotificationChannelReadiness;
  ConfiguredProviderName: string;
  ConfiguredProviderSource: string;
  ConfiguredSenderID: string | null;
  FromEmail: string;
  AllowFallbackWithoutTemplate: boolean;
  AgentInboxRoutingRegistered: boolean;
  ActiveAgentInboxAccountCount: number;
  Providers: EmailProviderDiagnosticSnapshot[];
  Summary: string;
  Warnings: string[];
}

export interface ChatChannelStatusSnapshot {
  Platform: string;
  Status: NotificationChannelReadiness;
  AdapterRegistered: boolean;
  ActiveAppCount: number;
  WebhookConfiguredCount: number;
  ReachableUserCount: number;
  ScopedTargetCount: number;
  Summary: string;
  Warnings: string[];
}

export interface WebPushChannelStatusSnapshot {
  Status: NotificationChannelReadiness;
  VapidConfigured: boolean;
  VapidPublicKey: string | null;
  ProviderName: string;
  ProviderActive: boolean;
  ActiveDeviceCount: number;
  Summary: string;
  Warnings: string[];
}

export interface MobilePushChannelStatusSnapshot {
  Status: NotificationChannelReadiness;
  ProviderName: string;
  ProviderActive: boolean;
  ExpoAccessTokenConfigured: boolean;
  ActiveDeviceCount: number;
  IOSDeviceCount: number;
  AndroidDeviceCount: number;
  Summary: string;
  Warnings: string[];
}

export interface SMSChannelStatusSnapshot {
  Status: NotificationChannelReadiness;
  ConfiguredProviders: string[];
  ConfiguredSource: string;
  MessageTypeName: string;
  ActiveProviders: string[];
  TwilioConfigured: boolean;
  Summary: string;
  Warnings: string[];
}

export interface AdminChannelsStatusSnapshot {
  AppBaseUrl: string | null;
  AppBaseUrlConfigured: boolean;
  AppBaseUrlWarning: string | null;
  MinPrivacyMode: string;
  TotalActiveUsers: number;
  Email: EmailChannelStatusSnapshot;
  Teams: ChatChannelStatusSnapshot;
  Slack: ChatChannelStatusSnapshot;
  WebPush: WebPushChannelStatusSnapshot;
  MobilePush: MobilePushChannelStatusSnapshot;
  SMS: SMSChannelStatusSnapshot;
}

interface ProviderRow {
  ID: string;
  Name: string;
  Status: string;
  SupportsSending: boolean;
  DefaultCredentialID?: string | null;
}

interface MessagingAppRow {
  ID: string;
  Name: string;
  CommunicationProviderID: string;
  CommunicationProvider?: string | null;
  Status: string;
  WebhookPath?: string | null;
}

interface PushDeviceRow {
  ID: string;
  Platform: string;
  Provider: string;
  IsActive: boolean;
}

interface ScopedTargetRow {
  ID: string;
  MessagingAppID: string;
}

interface ConversationRefRow {
  UserID: string;
  MessagingAppID?: string | null;
}

const KNOWN_EMAIL_PROVIDER_NAMES = ['SendGrid', 'Microsoft Graph', 'Postmark', 'Gmail', 'SMTP'] as const;
const MAX_ADMIN_DIAGNOSTIC_SCAN_ROWS = 5_000; // Upper bound for readiness count scans to keep admin health checks fast

/**
 * Metadata-driven notification admin check: grants access strictly to Owners or users
 * holding Update permission on `MJ: User Notification Types` (never hardcodes role names).
 */
export function IsNotificationChannelAdmin(
  caller: UserInfo | null | undefined,
  provider: IMetadataProvider | null | undefined,
): boolean {
  if (!caller?.ID) {
    return false;
  }
  if (caller.IsOwner === true || caller.Type?.trim().toLowerCase() === 'owner') {
    return true;
  }
  const notifTypeEntity = provider?.EntityByName('MJ: User Notification Types');
  if (notifTypeEntity && typeof notifTypeEntity.GetUserPermisions === 'function') {
    return notifTypeEntity.GetUserPermisions(caller).CanUpdate === true;
  }
  return false;
}

/**
 * Collects live, secret-free server configuration and readiness status across every outbound
 * notification channel (Email, Teams, Slack, Browser Web Push, Mobile Push, and SMS).
 */
export async function CollectNotificationAdminChannelsStatus(
  provider: IMetadataProvider,
  caller: UserInfo,
): Promise<AdminChannelsStatusSnapshot> {
  const rv = RunView.FromMetadataProvider(provider);
  const [
    providers,
    messagingApps,
    pushDevices,
    scopedTargets,
    dmConversations,
    totalActiveUsers,
    activeAgentInboxCount,
  ] = await Promise.all([
    loadSimpleRows<ProviderRow>(rv, 'MJ: Communication Providers', ['ID', 'Name', 'Status', 'SupportsSending', 'DefaultCredentialID'], undefined, caller),
    loadSimpleRows<MessagingAppRow>(rv, 'MJ: Messaging Apps', ['ID', 'Name', 'CommunicationProviderID', 'CommunicationProvider', 'Status', 'WebhookPath'], undefined, caller),
    loadSimpleRows<PushDeviceRow>(rv, 'MJ: User Push Devices', ['ID', 'Platform', 'Provider', 'IsActive'], 'IsActive=1', caller),
    loadSimpleRows<ScopedTargetRow>(rv, 'MJ: Scoped Notification Targets', ['ID', 'MessagingAppID'], undefined, caller),
    loadSimpleRows<ConversationRefRow>(rv, 'MJ: Messaging App User Conversations', ['UserID', 'MessagingAppID'], 'IsActive=1', caller),
    loadCount(rv, 'MJ: Users', 'IsActive=1', caller),
    loadCount(rv, 'MJ: Inbox Accounts', 'AgentID IS NOT NULL AND IsActive=1', caller),
  ]);

  const appBaseUrl = ResolveAppBaseUrl();
  const appBaseUrlConfigured = appBaseUrl !== null;
  const appBaseUrlWarning = appBaseUrlConfigured
    ? null
    : 'APP_BASE_URL is unset (nor notifications.appBaseUrl / MJ_MAGIC_LINK_EXPLORER_URL). Outbound emails and Teams/Slack messages will omit "Open in Inbox" deep-link buttons until configured.';

  return {
    AppBaseUrl: appBaseUrl,
    AppBaseUrlConfigured: appBaseUrlConfigured,
    AppBaseUrlWarning: appBaseUrlWarning,
    MinPrivacyMode: NotificationEngine.ResolveMinPrivacyMode(),
    TotalActiveUsers: totalActiveUsers,
    Email: buildEmailChannelStatus(providers, activeAgentInboxCount, appBaseUrlConfigured),
    Teams: buildChatChannelStatus('Microsoft Teams', 'teams', providers, messagingApps, dmConversations, scopedTargets, totalActiveUsers),
    Slack: buildChatChannelStatus('Slack', 'slack', providers, messagingApps, dmConversations, scopedTargets, totalActiveUsers),
    WebPush: buildWebPushChannelStatus(providers, pushDevices),
    MobilePush: buildMobilePushChannelStatus(providers, pushDevices),
    SMS: await buildSMSChannelStatus(providers, caller),
  };
}

function buildEmailChannelStatus(
  providers: readonly ProviderRow[],
  activeAgentInboxAccountCount: number,
  appBaseUrlConfigured: boolean,
): EmailChannelStatusSnapshot {
  const configured = NotificationEngine.ResolveEmailProvider();
  const configuredSenderId = NotificationEngine.ResolveEmailSenderID();
  const fromEmail = process.env.NOTIFICATION_FROM_EMAIL?.trim() || 'notifications@memberjunction.com';
  const allowFallback = NotificationEngine.IsFallbackEmailWithoutTemplateEnabled();
  const agentInboxRegistered = NotificationEngine.Instance.HasAgentInboxEmailSender;

  const diagnostics = buildEmailProviderDiagnostics(providers, configured.name);
  const selected = diagnostics.find((p) => p.IsSelected);
  const warnings: string[] = [];

  if (!appBaseUrlConfigured) {
    warnings.push('APP_BASE_URL is unset — email CTA links will be omitted.');
  }
  if (!selected || selected.Status !== 'Active' || !selected.SupportsSending) {
    warnings.push(`Configured email provider "${configured.name}" is missing, disabled, or cannot send.`);
  } else if (!selected.CredentialConfigured && !configuredSenderId) {
    warnings.push(`No environment credentials or default credential detected for "${configured.name}".`);
  }
  if (!allowFallback) {
    warnings.push('Types without an Email Template only send when NOTIFICATION_ALLOW_FALLBACK_EMAIL=true.');
  }

  let status: NotificationChannelReadiness = 'unconfigured';
  if (selected && selected.Status === 'Active' && selected.SupportsSending) {
    const hasCreds = selected.CredentialConfigured || Boolean(configuredSenderId);
    status = hasCreds && appBaseUrlConfigured ? 'ready' : 'warning';
  } else if (agentInboxRegistered && activeAgentInboxAccountCount > 0) {
    status = 'warning';
  }

  const summary =
    status === 'ready'
      ? `${configured.name} active · From ${fromEmail}`
      : selected?.Status === 'Active'
        ? `${configured.name} active — verify credentials & APP_BASE_URL`
        : `${configured.name} not active for outbound email`;

  return {
    Status: status,
    ConfiguredProviderName: configured.name,
    ConfiguredProviderSource: configured.setting,
    ConfiguredSenderID: configuredSenderId,
    FromEmail: fromEmail,
    AllowFallbackWithoutTemplate: allowFallback,
    AgentInboxRoutingRegistered: agentInboxRegistered,
    ActiveAgentInboxAccountCount: activeAgentInboxAccountCount,
    Providers: diagnostics,
    Summary: summary,
    Warnings: warnings,
  };
}

function buildEmailProviderDiagnostics(
  providers: readonly ProviderRow[],
  selectedName: string,
): EmailProviderDiagnosticSnapshot[] {
  const byLowerName = new Map<string, ProviderRow>();
  for (const p of providers) {
    byLowerName.set(p.Name.trim().toLowerCase(), p);
  }
  const namesToShow = new Set<string>(KNOWN_EMAIL_PROVIDER_NAMES);
  if (selectedName.trim()) {
    namesToShow.add(selectedName.trim());
  }

  const result: EmailProviderDiagnosticSnapshot[] = [];
  for (const name of namesToShow) {
    const row = byLowerName.get(name.toLowerCase());
    const isSelected = name.toLowerCase() === selectedName.trim().toLowerCase();
    result.push({
      Name: row?.Name ?? name,
      Status: row?.Status ?? 'NotSeeded',
      SupportsSending: Boolean(row?.SupportsSending),
      CredentialConfigured: Boolean(row?.DefaultCredentialID) || hasEmailProviderEnvCredentials(name),
      IsSelected: isSelected,
    });
  }
  return result;
}

function hasEmailProviderEnvCredentials(providerName: string): boolean {
  const key = providerName.trim().toLowerCase();
  if (key.includes('sendgrid')) {
    return Boolean(process.env.COMMUNICATION_VENDOR_API_KEY__SENDGRID?.trim());
  }
  if (key.includes('microsoft graph') || key.includes('msgraph') || key.includes('ms graph')) {
    return Boolean(
      process.env.AZURE_CLIENT_ID?.trim() &&
        process.env.AZURE_TENANT_ID?.trim() &&
        process.env.AZURE_CLIENT_SECRET?.trim(),
    );
  }
  if (key.includes('postmark')) {
    return Boolean(
      process.env.COMMUNICATION_VENDOR_API_KEY__POSTMARK?.trim() ||
        process.env.COMMUNICATION_VENDOR_SERVER_TOKEN__POSTMARK?.trim(),
    );
  }
  if (key.includes('gmail')) {
    return Boolean(
      process.env.GMAIL_CLIENT_ID?.trim() &&
        process.env.GMAIL_CLIENT_SECRET?.trim() &&
        (process.env.GMAIL_REFRESH_TOKEN?.trim() || process.env.GMAIL_SERVICE_ACCOUNT_EMAIL?.trim()),
    );
  }
  if (key.includes('smtp')) {
    return Boolean(process.env.SMTP_HOST?.trim());
  }
  return false;
}

function buildChatChannelStatus(
  platformLabel: string,
  platformMatch: string,
  providers: readonly ProviderRow[],
  messagingApps: readonly MessagingAppRow[],
  dmConversations: readonly ConversationRefRow[],
  scopedTargets: readonly ScopedTargetRow[],
  totalActiveUsers: number,
): ChatChannelStatusSnapshot {
  const matchingProviders = providers.filter((p) => p.Name.toLowerCase().includes(platformMatch));
  const providerIds = new UUIDSet(matchingProviders.map((p) => p.ID));
  const matchingApps = messagingApps.filter(
    (app) =>
      providerIds.Has(app.CommunicationProviderID) ||
      (app.CommunicationProvider ?? '').toLowerCase().includes(platformMatch),
  );
  const activeApps = matchingApps.filter((a) => a.Status === 'Active');
  const activeAppIds = new UUIDSet(activeApps.map((a) => a.ID));
  const webhookCount = activeApps.filter((a) => Boolean(a.WebhookPath?.trim())).length;

  const adapterRegistered = NotificationEngine.Instance.MessagingSenders.some((s) =>
    s.PlatformName.toLowerCase().includes(platformMatch),
  );

  const reachableUsers = new UUIDSet();
  for (const conv of dmConversations) {
    if (!conv.UserID) continue;
    if (conv.MessagingAppID && activeAppIds.Size > 0 && !activeAppIds.Has(conv.MessagingAppID)) {
      continue;
    }
    if (activeAppIds.Size > 0) {
      reachableUsers.Add(conv.UserID);
    }
  }
  const scopedTargetCount = scopedTargets.filter((t) => activeAppIds.Has(t.MessagingAppID)).length;

  const warnings: string[] = [];
  if (!adapterRegistered) {
    warnings.push(`No live ${platformLabel} notification sender is registered on this MJAPI process.`);
  }
  if (activeApps.length === 0) {
    warnings.push(`No active MJ: Messaging Apps record is configured for ${platformLabel}.`);
  } else if (webhookCount === 0) {
    warnings.push(`${platformLabel} app has no WebhookPath configured.`);
  }
  if (adapterRegistered && activeApps.length > 0 && reachableUsers.Size === 0 && scopedTargetCount === 0) {
    warnings.push(`0 of ${totalActiveUsers} active users have a saved ${platformLabel} DM conversation yet.`);
  }

  let status: NotificationChannelReadiness = 'unconfigured';
  if (adapterRegistered && activeApps.length > 0 && (reachableUsers.Size > 0 || scopedTargetCount > 0)) {
    status = 'ready';
  } else if (adapterRegistered || activeApps.length > 0) {
    status = 'warning';
  }

  const summary =
    status === 'ready'
      ? `${activeApps.length} active app${activeApps.length === 1 ? '' : 's'} · ${reachableUsers.Size}/${totalActiveUsers} users reachable`
      : activeApps.length > 0
        ? `${activeApps.length} app configured — ${adapterRegistered ? 'awaiting user DMs/targets' : 'bot adapter not registered'}`
        : `Not configured (${platformLabel} bot & webhook inactive)`;

  return {
    Platform: platformLabel,
    Status: status,
    AdapterRegistered: adapterRegistered,
    ActiveAppCount: activeApps.length,
    WebhookConfiguredCount: webhookCount,
    ReachableUserCount: reachableUsers.Size,
    ScopedTargetCount: scopedTargetCount,
    Summary: summary,
    Warnings: warnings,
  };
}

function buildWebPushChannelStatus(
  providers: readonly ProviderRow[],
  pushDevices: readonly PushDeviceRow[],
): WebPushChannelStatusSnapshot {
  const webPushCfg = NotificationEngine.ResolveWebPushClientConfig();
  const providerSetting = NotificationEngine.ResolveWebPushProvider();
  const providerRow = providers.find((p) => p.Name.trim().toLowerCase() === providerSetting.name.trim().toLowerCase());
  const providerActive = Boolean(providerRow && providerRow.Status === 'Active' && providerRow.SupportsSending);
  const activeDeviceCount = pushDevices.filter((d) => d.Provider === 'WebPush').length;

  const vapidConfigured = webPushCfg.WebPushEnabled;
  const warnings: string[] = [];
  if (!vapidConfigured) {
    warnings.push('Set VAPID_SUBJECT, VAPID_PUBLIC_KEY, and VAPID_PRIVATE_KEY (or mj.config.cjs notifications.webPush) to enable closed-tab Browser Web Push.');
  }
  if (!providerActive) {
    warnings.push(`Communication Provider "${providerSetting.name}" is not active or does not support sending.`);
  }

  let status: NotificationChannelReadiness = 'unconfigured';
  if (vapidConfigured && providerActive) {
    status = 'ready';
  } else if (vapidConfigured || providerActive) {
    status = 'warning';
  }

  const summary =
    status === 'ready'
      ? `VAPID active · ${activeDeviceCount} browser subscription${activeDeviceCount === 1 ? '' : 's'}`
      : vapidConfigured
        ? 'VAPID keys set — activate Web Push provider'
        : 'VAPID keys not configured';

  return {
    Status: status,
    VapidConfigured: vapidConfigured,
    VapidPublicKey: webPushCfg.VapidPublicKey,
    ProviderName: providerSetting.name,
    ProviderActive: providerActive,
    ActiveDeviceCount: activeDeviceCount,
    Summary: summary,
    Warnings: warnings,
  };
}

function buildMobilePushChannelStatus(
  providers: readonly ProviderRow[],
  pushDevices: readonly PushDeviceRow[],
): MobilePushChannelStatusSnapshot {
  const providerSetting = NotificationEngine.ResolvePushProvider();
  const providerRow = providers.find((p) => p.Name.trim().toLowerCase() === providerSetting.name.trim().toLowerCase());
  const providerActive = Boolean(providerRow && providerRow.Status === 'Active' && providerRow.SupportsSending);
  const expoAccessTokenConfigured = Boolean(
    providerRow?.DefaultCredentialID || process.env.EXPO_ACCESS_TOKEN?.trim(),
  );

  const mobileDevices = pushDevices.filter((d) => d.Provider === 'Expo' || d.Provider === 'APNs' || d.Provider === 'FCM');
  const iosCount = mobileDevices.filter((d) => d.Platform === 'iOS').length;
  const androidCount = mobileDevices.filter((d) => d.Platform === 'Android').length;

  const warnings: string[] = [];
  if (!providerActive) {
    warnings.push(`Push provider "${providerSetting.name}" is missing or disabled in MJ: Communication Providers.`);
  }
  if (!expoAccessTokenConfigured) {
    warnings.push('EXPO_ACCESS_TOKEN is optional for dev builds but recommended for production APNs/FCM throughput.');
  }

  let status: NotificationChannelReadiness = 'unconfigured';
  if (providerActive && (expoAccessTokenConfigured || mobileDevices.length > 0)) {
    status = 'ready';
  } else if (providerActive) {
    status = 'warning';
  }

  const summary =
    status === 'ready'
      ? `${providerSetting.name} active · ${mobileDevices.length} device${mobileDevices.length === 1 ? '' : 's'} (${iosCount} iOS, ${androidCount} Android)`
      : providerActive
        ? `${providerSetting.name} active · 0 registered mobile devices`
        : `${providerSetting.name} provider disabled`;

  return {
    Status: status,
    ProviderName: providerSetting.name,
    ProviderActive: providerActive,
    ExpoAccessTokenConfigured: expoAccessTokenConfigured,
    ActiveDeviceCount: mobileDevices.length,
    IOSDeviceCount: iosCount,
    AndroidDeviceCount: androidCount,
    Summary: summary,
    Warnings: warnings,
  };
}

async function buildSMSChannelStatus(
  providers: readonly ProviderRow[],
  caller: UserInfo,
): Promise<SMSChannelStatusSnapshot> {
  const choice = NotificationEngine.ResolveSMSProviders();
  const messageTypeName = NotificationEngine.ResolveSMSMessageType();
  const activeProviders: string[] = [];
  const warnings: string[] = [];

  try {
    const commEngine = CommunicationEngine.Instance;
    if (!commEngine.Loaded) {
      await commEngine.Config(false, caller);
    }
    const smsBaseType = commEngine.BaseMessageTypes.find(
      (t) => t.Type.trim().toLowerCase() === SMS_BASE_MESSAGE_TYPE.toLowerCase(),
    );
    const chain = BuildSMSProviderChain(choice, commEngine.Providers, messageTypeName, smsBaseType?.ID ?? null);
    for (const c of chain.Chain) {
      activeProviders.push(c.ProviderName);
    }
    if (chain.Unknown.length > 0) {
      warnings.push(`Unknown SMS provider(s): ${chain.Unknown.join(', ')}.`);
    }
    if (chain.Unusable.length > 0) {
      warnings.push(`Disabled or send-incapable SMS provider(s): ${chain.Unusable.join(', ')}.`);
    }
  } catch {
    for (const name of choice.Names) {
      const match = providers.find((p) => p.Name.trim().toLowerCase() === name.trim().toLowerCase());
      if (match && match.Status === 'Active' && match.SupportsSending) {
        activeProviders.push(match.Name);
      }
    }
  }

  const twilioRow = providers.find((p) => p.Name.trim().toLowerCase() === 'twilio');
  const twilioEnvOk = Boolean(
    process.env.TWILIO_ACCOUNT_SID?.trim() &&
      process.env.TWILIO_AUTH_TOKEN?.trim() &&
      process.env.TWILIO_PHONE_NUMBER?.trim(),
  );
  const twilioConfigured = Boolean(twilioRow?.DefaultCredentialID) || twilioEnvOk;
  const anyActiveHasCreds = activeProviders.some((name) => hasSMSProviderCredentials(name, providers));

  if (activeProviders.length === 0) {
    warnings.push(`No active SMS provider found for chain [${choice.Names.join(' -> ')}].`);
  } else if (!anyActiveHasCreds) {
    warnings.push(`No carrier credentials detected for active SMS provider(s): ${activeProviders.join(', ')}.`);
  }

  let status: NotificationChannelReadiness = 'unconfigured';
  if (activeProviders.length > 0 && anyActiveHasCreds) {
    status = 'ready';
  } else if (activeProviders.length > 0 || twilioConfigured) {
    status = 'warning';
  }

  const summary =
    status === 'ready'
      ? `${activeProviders.join(' → ')} ready (${messageTypeName})`
      : activeProviders.length > 0
        ? `${activeProviders.join(' → ')} active — configure carrier credentials`
        : `SMS inactive (${choice.Names.join(', ')} unconfigured)`;

  return {
    Status: status,
    ConfiguredProviders: [...choice.Names],
    ConfiguredSource: choice.Setting,
    MessageTypeName: messageTypeName,
    ActiveProviders: activeProviders,
    TwilioConfigured: twilioConfigured,
    Summary: summary,
    Warnings: warnings,
  };
}

function hasSMSProviderCredentials(providerName: string, providers: readonly ProviderRow[]): boolean {
  const row = providers.find((p) => p.Name.trim().toLowerCase() === providerName.trim().toLowerCase());
  if (row?.DefaultCredentialID) {
    return true;
  }
  const key = providerName.trim().toLowerCase();
  if (key.includes('twilio')) {
    return Boolean(
      process.env.TWILIO_ACCOUNT_SID?.trim() &&
        process.env.TWILIO_AUTH_TOKEN?.trim() &&
        process.env.TWILIO_PHONE_NUMBER?.trim(),
    );
  }
  if (key.includes('telnyx')) {
    return Boolean(process.env.TELNYX_API_KEY?.trim() && process.env.TELNYX_PHONE_NUMBER?.trim());
  }
  if (key.includes('signalwire')) {
    return Boolean(
      process.env.SIGNALWIRE_PROJECT_ID?.trim() &&
        process.env.SIGNALWIRE_API_TOKEN?.trim() &&
        process.env.SIGNALWIRE_SPACE_URL?.trim() &&
        process.env.SIGNALWIRE_PHONE_NUMBER?.trim(),
    );
  }
  return false;
}

async function loadSimpleRows<T>(
  rv: RunView,
  entityName: string,
  fields: string[],
  extraFilter: string | undefined,
  caller: UserInfo,
): Promise<T[]> {
  try {
    const res = await rv.RunView<T>(
      {
        EntityName: entityName,
        Fields: fields,
        ...(extraFilter ? { ExtraFilter: extraFilter } : {}),
        MaxRows: MAX_ADMIN_DIAGNOSTIC_SCAN_ROWS,
        ResultType: 'simple',
      },
      caller,
    );
    return res.Success && Array.isArray(res.Results) ? res.Results : [];
  } catch {
    return [];
  }
}

async function loadCount(
  rv: RunView,
  entityName: string,
  extraFilter: string,
  caller: UserInfo,
): Promise<number> {
  try {
    const res = await rv.RunView(
      {
        EntityName: entityName,
        ExtraFilter: extraFilter,
        ResultType: 'count_only',
      },
      caller,
    );
    return res.Success ? res.TotalRowCount : 0;
  } catch {
    return 0;
  }
}

/** Ensures `UUIDsEqual` helper stays available when matching provider IDs across SQL/PG casing. */
export function MatchesProviderId(left: string | null | undefined, right: string | null | undefined): boolean {
  return UUIDsEqual(left, right);
}
