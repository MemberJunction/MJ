/**
 * Pure L0 Connect Account Wizard & Post-Connect Applications/Agents Binding Engine.
 * Zero Angular, React, DOM, or MemberJunction runtime dependencies.
 *
 * Powers the shared L2 `<mj-connect-account-dialog>` reused across both
 * **My Connected Accounts** and **Unified Inbox** so both surfaces stay 100% in sync.
 */

import { IdsEqual } from './id-compare.js';

/** Minimal projection of `MJ: Inbox Channel Types` required by L0 channel resolution. */
export interface InboxChannelTypeLite {
  ID: string;
  Name: string;
  DisplayName: string;
  DriverClass: string;
  Description?: string | null;
  Icon?: string | null;
  UserConnectedAccountTypeID?: string | null;
  IsActive: boolean;
}

/** Minimal projection of `MJ: Inbox Accounts` required by L0 channel resolution. */
export interface InboxAccountLite {
  ID: string;
  ChannelTypeID: string;
  UserConnectedAccountID?: string | null;
  DisplayLabel: string;
  AddressOrHandle?: string | null;
  IsActive: boolean;
}

/** Minimal projection of an application target row (`MJ: Applications`). */
export interface PostConnectAppTargetLite {
  EntityID: string;
  RecordID: string;
  Name: string;
  Subtitle?: string | null;
  IconClass?: string | null;
}

/** Single Inbox channel toggle option displayed inside the Unified Inbox card in Step 3. */
export interface PostConnectInboxChannelOption {
  ChannelTypeId: string;
  DriverClass: string;
  Name: string;
  DisplayName: string;
  Description: string;
  IconClass: string;
  ExistingInboxAccountId: string | null;
  InitiallyEnabled: boolean;
}

/** Structured Application entry rendered in the Applications section of Step 3. */
export interface PostConnectApplicationItem {
  Key: string;
  Kind: 'unified-inbox' | 'app-binding';
  ApplicationId: string | null;
  EntityId: string | null;
  Name: string;
  Subtitle: string;
  IconClass: string;
  InboxChannels: readonly PostConnectInboxChannelOption[];
  InitiallyBound: boolean;
}

/** Submission emitted when the user clicks `Save & Enable` in Step 3. */
export interface PostConnectInboxChannelSelection {
  ChannelTypeId: string;
  DriverClass: string;
  DisplayName: string;
  ExistingInboxAccountId: string | null;
  Enabled: boolean;
}

/** Complete post-connect binding submission for both Applications and AI Agents. */
export interface PostConnectBindingsSubmission {
  AccountId: string;
  InboxChannelSelections: readonly PostConnectInboxChannelSelection[];
  SelectedApplicationIds: readonly string[];
  SelectedAgentIds: readonly string[];
}

const M365_TYPE_CODES: ReadonlySet<string> = new Set([
  'microsoft365',
  'microsoft-teams',
  'teams',
]);

const GOOGLE_TYPE_CODES: ReadonlySet<string> = new Set([
  'google',
  'google-workspace',
  'gmail',
]);

const SLACK_TYPE_CODES: ReadonlySet<string> = new Set(['slack']);

/**
 * Driver classes that require explicit organization-level opt-in (stored outside `metadata/` sync
 * files in `MJ: Application Settings`) before appearing to end users in Connected Accounts & Inbox.
 */
export const OPT_IN_ORG_INBOX_CHANNEL_DRIVERS: ReadonlySet<string> = new Set(['GoogleChat']);

/** Return `true` when `driverClass` is an org-level opt-in Inbox channel toggleable in Admin Connectors. */
export function IsOptInOrgInboxChannelDriver(driverClass: string | null | undefined): boolean {
  return OPT_IN_ORG_INBOX_CHANNEL_DRIVERS.has((driverClass ?? '').trim());
}

/**
 * Apply server-reported opt-in org enablement flags (`GET /oauth/connected-accounts/providers`
 * `inboxChannelOrgEnabled`) to `MJ: Inbox Channel Types` projections. Fails closed (`IsActive: false`)
 * for opt-in channels whenever the org flag is absent or `false`.
 */
export function ApplyOptInInboxChannelOrgSettings(
  channelTypes: readonly InboxChannelTypeLite[],
  orgEnabledByDriver: Readonly<Record<string, boolean>> | null | undefined,
): InboxChannelTypeLite[] {
  return channelTypes.map((ct) => {
    if (!IsOptInOrgInboxChannelDriver(ct.DriverClass)) {
      return ct;
    }
    const orgEnabled = orgEnabledByDriver?.[ct.DriverClass] === true;
    return {
      ...ct,
      IsActive: Boolean(ct.IsActive) && orgEnabled,
    };
  });
}

/** Human-friendly display name for an Inbox channel in the post-connect binding dialog. */
export function FormatInboxChannelFriendlyName(driverClass: string, displayName: string): string {
  switch (driverClass) {
    case 'OutlookGraph':
      return 'Outlook Email';
    case 'TeamsDelegatedChat':
      return 'Microsoft Teams';
    case 'TeamsDelegatedChannels':
      return 'Microsoft Teams Channels';
    case 'GmailOAuth':
      return 'Gmail';
    case 'GoogleChat':
      return 'Google Chat';
    case 'SlackOAuth':
    case 'SlackChannelProvider':
    case 'Slack':
      return 'Slack';
    default:
      return displayName.trim() || driverClass;
  }
}

/** Concise one-line description for an Inbox channel checkbox in the post-connect dialog. */
export function FormatInboxChannelDescription(
  driverClass: string,
  fallbackDescription?: string | null,
): string {
  switch (driverClass) {
    case 'OutlookGraph':
      return 'Read, triage, and reply to Microsoft Outlook email and calendar invites';
    case 'TeamsDelegatedChat':
      return 'Follow and reply to Microsoft Teams 1:1 and group chats';
    case 'TeamsDelegatedChannels':
      return 'Follow and reply to Microsoft Teams team channels (requires Teams channel permissions)';
    case 'GmailOAuth':
      return 'Read, triage, and reply to Gmail threads with label sync';
    case 'GoogleChat':
      return 'Follow and reply to Google Chat spaces, group chats, and direct messages (Google Workspace)';
    case 'SlackOAuth':
    case 'SlackChannelProvider':
    case 'Slack':
      return 'Follow and reply to Slack channels and direct messages';
    default:
      return fallbackDescription?.trim() || 'Sync and reply inside Unified Inbox';
  }
}

/** Default Font Awesome icon class for an Inbox channel. */
export function ResolveInboxChannelIconClass(
  driverClass: string,
  explicitIcon?: string | null,
): string {
  if (explicitIcon && explicitIcon.trim()) {
    return explicitIcon.trim();
  }
  switch (driverClass) {
    case 'OutlookGraph':
    case 'GmailOAuth':
      return 'fa-solid fa-envelope';
    case 'TeamsDelegatedChannels':
      return 'fa-solid fa-hashtag';
    case 'TeamsDelegatedChat':
    case 'GoogleChat':
    case 'SlackOAuth':
    case 'SlackChannelProvider':
    case 'Slack':
      return 'fa-solid fa-comments';
    default:
      return 'fa-solid fa-inbox';
  }
}

function matchLinkedInboxChannelTypes(params: {
  AccountTypeId: string;
  AccountTypeCode: string;
  ChannelTypes: readonly InboxChannelTypeLite[];
  ActiveOnly: boolean;
  OptInOnly: boolean;
}): InboxChannelTypeLite[] {
  const cleanCode = params.AccountTypeCode.trim().toLowerCase();
  const matched: InboxChannelTypeLite[] = [];
  const seenIds: string[] = [];

  const addIfUnique = (ct: InboxChannelTypeLite): void => {
    if (params.ActiveOnly && !ct.IsActive) return;
    if (params.OptInOnly && !IsOptInOrgInboxChannelDriver(ct.DriverClass)) return;
    if (seenIds.some((id) => IdsEqual(id, ct.ID))) return;
    seenIds.push(ct.ID);
    matched.push(ct);
  };

  for (const ct of params.ChannelTypes) {
    if (params.ActiveOnly && !ct.IsActive) continue;
    if (params.OptInOnly && !IsOptInOrgInboxChannelDriver(ct.DriverClass)) continue;
    if (ct.UserConnectedAccountTypeID && IdsEqual(ct.UserConnectedAccountTypeID, params.AccountTypeId)) {
      addIfUnique(ct);
      continue;
    }
    if (
      M365_TYPE_CODES.has(cleanCode) &&
      (ct.DriverClass === 'OutlookGraph' ||
        ct.DriverClass === 'TeamsDelegatedChat' ||
        ct.DriverClass === 'TeamsDelegatedChannels')
    ) {
      addIfUnique(ct);
      continue;
    }
    if (GOOGLE_TYPE_CODES.has(cleanCode) && (ct.DriverClass === 'GmailOAuth' || ct.DriverClass === 'GoogleChat')) {
      addIfUnique(ct);
      continue;
    }
    if (SLACK_TYPE_CODES.has(cleanCode) && ct.DriverClass.toLowerCase().includes('slack')) {
      addIfUnique(ct);
    }
  }

  // Deterministic friendly ordering: Mail first (Outlook/Gmail), then Messaging (Teams/Google Chat/Slack), then alpha.
  const driverOrder = (driver: string): number => {
    if (driver === 'OutlookGraph' || driver === 'GmailOAuth') return 0;
    if (driver === 'TeamsDelegatedChat') return 1;
    if (driver === 'TeamsDelegatedChannels' || driver === 'GoogleChat') return 2;
    if (driver.toLowerCase().includes('slack')) return 3;
    return 10;
  };
  matched.sort((a, b) => {
    const rankDiff = driverOrder(a.DriverClass) - driverOrder(b.DriverClass);
    if (rankDiff !== 0) return rankDiff;
    return a.DisplayName.localeCompare(b.DisplayName);
  });
  return matched;
}

/**
 * Determine which active `MJ: Inbox Channel Types` can be powered by a connected account
 * (mirroring `InboxService.DiscoverConnectedAccounts` so Microsoft 365 powers both
 * Outlook Email and Microsoft Teams, Google powers Gmail + org-enabled Google Chat, Slack powers
 * Slack, plus any custom channel type linked via `UserConnectedAccountTypeID`).
 */
export function ResolveEligibleInboxChannelsForAccount(params: {
  AccountId: string;
  AccountTypeId: string;
  AccountTypeCode: string;
  ChannelTypes: readonly InboxChannelTypeLite[];
  ExistingInboxAccounts: readonly InboxAccountLite[];
  DefaultEnableWhenNew: boolean;
}): PostConnectInboxChannelOption[] {
  const matchedTypes = matchLinkedInboxChannelTypes({
    AccountTypeId: params.AccountTypeId,
    AccountTypeCode: params.AccountTypeCode,
    ChannelTypes: params.ChannelTypes,
    ActiveOnly: true,
    OptInOnly: false,
  });

  const accountInboxRows = params.ExistingInboxAccounts.filter(
    (row) => row.UserConnectedAccountID && IdsEqual(row.UserConnectedAccountID, params.AccountId),
  );

  return matchedTypes.map((ct) => {
    const existing = accountInboxRows.find((row) => IdsEqual(row.ChannelTypeID, ct.ID)) ?? null;
    return {
      ChannelTypeId: ct.ID,
      DriverClass: ct.DriverClass,
      Name: ct.Name,
      DisplayName: FormatInboxChannelFriendlyName(ct.DriverClass, ct.DisplayName || ct.Name),
      Description: FormatInboxChannelDescription(ct.DriverClass, ct.Description),
      IconClass: ResolveInboxChannelIconClass(ct.DriverClass, ct.Icon),
      ExistingInboxAccountId: existing?.ID ?? null,
      InitiallyEnabled: existing ? Boolean(existing.IsActive) : params.DefaultEnableWhenNew,
    };
  });
}

/**
 * Resolve linked `MJ: Inbox Channel Types` associated with a Connected Account Type for the
 * Owner-only **Organization Connectors** admin UI. Set `OptInOnly: true` (default) to expose
 * toggles strictly for opt-in channels (e.g., Google Chat) and protect always-on channels like Gmail.
 */
export function ResolveLinkedInboxChannelsForAccountType(params: {
  AccountTypeId: string;
  AccountTypeCode: string;
  ChannelTypes: readonly InboxChannelTypeLite[];
  OptInOnly?: boolean;
}): InboxChannelTypeLite[] {
  return matchLinkedInboxChannelTypes({
    AccountTypeId: params.AccountTypeId,
    AccountTypeCode: params.AccountTypeCode,
    ChannelTypes: params.ChannelTypes,
    ActiveOnly: false,
    OptInOnly: params.OptInOnly ?? true,
  });
}

function isInboxApplicationName(name: string): boolean {
  const lower = name.trim().toLowerCase();
  return lower === 'inbox' || lower === 'unified inbox';
}

/**
 * Build the structured **Applications** section for Step 3 of the Connect Account dialog:
 * - Puts **Unified Inbox** first with 1-click channel checkboxes whenever the connected account
 *   powers one or more active Inbox channels (e.g., Outlook Email + Microsoft Teams for Microsoft 365,
 *   Gmail for Google).
 * - Preserves any additional MJ Applications from `ApplicationTargets` (excluding a duplicate raw
 *   `Inbox` row when the channel-powered Unified Inbox card is already shown).
 */
export function BuildPostConnectApplicationItems(params: {
  AccountId: string;
  AccountTypeId: string;
  AccountTypeCode: string;
  AccountTypeName: string;
  ChannelTypes: readonly InboxChannelTypeLite[];
  ExistingInboxAccounts: readonly InboxAccountLite[];
  ApplicationTargets: readonly PostConnectAppTargetLite[];
  BoundApplicationIds: readonly string[];
  DefaultEnableInboxChannels: boolean;
}): PostConnectApplicationItem[] {
  const items: PostConnectApplicationItem[] = [];
  const eligibleChannels = ResolveEligibleInboxChannelsForAccount({
    AccountId: params.AccountId,
    AccountTypeId: params.AccountTypeId,
    AccountTypeCode: params.AccountTypeCode,
    ChannelTypes: params.ChannelTypes,
    ExistingInboxAccounts: params.ExistingInboxAccounts,
    DefaultEnableWhenNew: params.DefaultEnableInboxChannels,
  });

  const inboxAppTarget = params.ApplicationTargets.find((app) => isInboxApplicationName(app.Name)) ?? null;

  if (eligibleChannels.length > 0) {
    const channelNames = eligibleChannels.map((c) => c.DisplayName).join(' + ');
    items.push({
      Key: 'unified-inbox',
      Kind: 'unified-inbox',
      ApplicationId: inboxAppTarget?.RecordID ?? null,
      EntityId: inboxAppTarget?.EntityID ?? null,
      Name: 'Unified Inbox',
      Subtitle: `Power ${channelNames} from this ${params.AccountTypeName} account`,
      IconClass: 'fa-solid fa-envelope',
      InboxChannels: eligibleChannels,
      InitiallyBound: eligibleChannels.some((c) => c.InitiallyEnabled),
    });
  }

  for (const app of params.ApplicationTargets) {
    if (eligibleChannels.length > 0 && isInboxApplicationName(app.Name)) {
      continue;
    }
    const isBound = params.BoundApplicationIds.some((id) => IdsEqual(id, app.RecordID));
    items.push({
      Key: `app:${app.RecordID.toLowerCase()}`,
      Kind: 'app-binding',
      ApplicationId: app.RecordID,
      EntityId: app.EntityID,
      Name: app.Name,
      Subtitle: app.Subtitle?.trim() || 'Application access',
      IconClass: app.IconClass?.trim() || 'fa-solid fa-layer-group',
      InboxChannels: [],
      InitiallyBound: isBound,
    });
  }

  return items;
}
