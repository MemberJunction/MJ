/**
 * Pure L0 provider-agnostic channel subscription engine for Unified Inbox.
 * Zero Angular, React, DOM, or MemberJunction runtime dependencies.
 *
 * Powers channel-based providers (Microsoft Teams Channels, Slack Channels, and future
 * channel-shaped drivers) with a single canonical configuration contract:
 * - `'all_except_suppressed'`: auto-includes every channel the user belongs to (and any new
 *   channel they join later) except IDs listed in `SuppressedChannelIDs`.
 * - `'selected_only'`: syncs only channels explicitly listed in `SelectedChannelIDs`.
 * - `'none'`: syncs no channels.
 * Plus per-account `FilterMode` (`'all_messages'` vs `'mentions_and_participating'`).
 */

/** Channel subscription selection strategy shared across all channel-based Inbox providers. */
export type ChannelSubscriptionMode = 'all_except_suppressed' | 'selected_only' | 'none';

/** Message-level filter applied within subscribed channels. */
export type ChannelSubscriptionFilterMode = 'all_messages' | 'mentions_and_participating';

/** Provider-agnostic channel subscription configuration persisted in `MJ: Inbox Accounts.SyncPolicyJSON`. */
export interface ChannelSubscriptionConfig {
  Mode: ChannelSubscriptionMode;
  SuppressedChannelIDs: string[];
  SelectedChannelIDs: string[];
  FilterMode: ChannelSubscriptionFilterMode;
}

/** Single discoverable channel returned by `Inbox.ListDiscoverableChannels` for picker UIs. */
export interface InboxDiscoverableChannelModel {
  /** Provider-canonical channel identifier (e.g. `<teamId>::<channelId>` for Teams, `C01234` for Slack). */
  ID: string;
  /** Human-readable channel name (e.g. `General`, `engineering`). */
  Name: string;
  /** Optional parent group identifier (e.g. Teams `teamId`, Slack workspace `team_id`). */
  GroupID?: string | null;
  /** Optional parent group display name (e.g. Teams team displayName, Slack workspace name). */
  GroupName?: string | null;
  /** Optional channel topic or description. */
  Description?: string | null;
  /** True for private/invite-only channels. */
  IsPrivate?: boolean;
  /** True for cross-org / externally shared channels. */
  IsShared?: boolean;
  /** True for archived channels. */
  IsArchived?: boolean;
  /** True when the signed-in user is currently a member of the channel. */
  IsMember?: boolean;
  /** Optional member count when reported by the provider. */
  MemberCount?: number | null;
  /** Optional validated https:// deep-link URL to open the channel natively. */
  WebUrl?: string | null;
}

/** Result returned by `Inbox.ListDiscoverableChannels`. */
export interface InboxListDiscoverableChannelsResult {
  Success: boolean;
  AccountID: string;
  Channels: InboxDiscoverableChannelModel[];
  Subscription: ChannelSubscriptionConfig;
  /** True when the provider lacks tenant-admin-consented OAuth scopes (e.g. Teams `ChannelMessage.Read.All`). */
  AdminConsentRequired?: boolean;
  /** Explicit list of missing delegated OAuth scopes when scope degradation occurs. */
  MissingScopes?: string[];
  /** Non-fatal informational or degraded-scope notice shown inline in the picker UI. */
  WarningMessage?: string | null;
  ErrorMessage?: string | null;
}

/** Request payload for `Inbox.UpdateChannelSubscription`. */
export interface InboxUpdateChannelSubscriptionRequest {
  AccountID: string;
  Subscription: ChannelSubscriptionConfig;
  ResetCursor?: boolean;
}

/** Result returned by `Inbox.UpdateChannelSubscription`. */
export interface InboxUpdateChannelSubscriptionResult {
  Success: boolean;
  AccountID: string;
  Subscription?: ChannelSubscriptionConfig;
  ErrorMessage?: string | null;
}

/** Strict validation result returned by {@link ValidateChannelSubscriptionConfig}. */
export type ChannelSubscriptionValidationResult =
  | { Valid: true; Config: ChannelSubscriptionConfig }
  | { Valid: false; Errors: string[] };

/** Maximum channel IDs stored in either allowlist or suppress list per account. */
export const MAX_CHANNEL_SUBSCRIPTION_IDS = 2000; // bounds SyncPolicyJSON payload size for large workspaces

/** Maximum character length of a single channel identifier. */
export const MAX_CHANNEL_SUBSCRIPTION_ID_LENGTH = 512; // accommodates composite `<teamId>::<channelId>` IDs with headroom

const CONTROL_CHAR_REGEX = /[\u0000-\u001F\u007F]/;

/** Default channel subscription: opt-in (`none`) until the user selects All or Selected channels. */
export const DEFAULT_CHANNEL_SUBSCRIPTION_CONFIG: Readonly<ChannelSubscriptionConfig> = Object.freeze({
  Mode: 'none',
  SuppressedChannelIDs: [],
  SelectedChannelIDs: [],
  FilterMode: 'all_messages',
});

/** Driver classes supporting provider-agnostic {@link ChannelSubscriptionConfig}. */
const CHANNEL_SUBSCRIPTION_SUPPORTED_DRIVERS: ReadonlySet<string> = new Set([
  'teamsdelegatedchannels',
  'slack',
  'googlechat',
]);

/** Returns `true` when `driverClass` supports channel-level discovery and subscription filtering. */
export function IsChannelSubscriptionSupportedDriver(driverClass: string | null | undefined): boolean {
  const norm = (driverClass ?? '').trim().toLowerCase();
  return norm.length > 0 && CHANNEL_SUBSCRIPTION_SUPPORTED_DRIVERS.has(norm);
}

/** Creates a fresh mutable clone of {@link DEFAULT_CHANNEL_SUBSCRIPTION_CONFIG}. */
export function CreateDefaultChannelSubscriptionConfig(): ChannelSubscriptionConfig {
  return {
    Mode: 'none',
    SuppressedChannelIDs: [],
    SelectedChannelIDs: [],
    FilterMode: 'all_messages',
  };
}

function isValidMode(value: unknown): value is ChannelSubscriptionMode {
  return value === 'all_except_suppressed' || value === 'selected_only' || value === 'none';
}

function isValidFilterMode(value: unknown): value is ChannelSubscriptionFilterMode {
  return value === 'all_messages' || value === 'mentions_and_participating';
}

function normalizeIdList(raw: unknown): string[] {
  if (!Array.isArray(raw)) {
    return [];
  }
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (
      !trimmed ||
      trimmed.length > MAX_CHANNEL_SUBSCRIPTION_ID_LENGTH ||
      CONTROL_CHAR_REGEX.test(trimmed) ||
      seen.has(trimmed)
    ) {
      continue;
    }
    seen.add(trimmed);
    out.push(trimmed);
    if (out.length >= MAX_CHANNEL_SUBSCRIPTION_IDS) {
      break;
    }
  }
  return out;
}

/**
 * Normalize an arbitrary persisted or partial object into a valid {@link ChannelSubscriptionConfig}.
 * Accepts both PascalCase and camelCase property names for backwards/wire resilience.
 */
export function NormalizeChannelSubscriptionConfig(raw: unknown): ChannelSubscriptionConfig {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return CreateDefaultChannelSubscriptionConfig();
  }
  const obj = raw as Record<string, unknown>;
  const rawMode = obj['Mode'] ?? obj['mode'];
  const rawFilterMode = obj['FilterMode'] ?? obj['filterMode'];
  const rawSuppressed = obj['SuppressedChannelIDs'] ?? obj['suppressedChannelIds'];
  const rawSelected = obj['SelectedChannelIDs'] ?? obj['selectedChannelIds'];

  return {
    Mode: isValidMode(rawMode) ? rawMode : 'none',
    SuppressedChannelIDs: normalizeIdList(rawSuppressed),
    SelectedChannelIDs: normalizeIdList(rawSelected),
    FilterMode: isValidFilterMode(rawFilterMode) ? rawFilterMode : 'all_messages',
  };
}

/**
 * Strictly validate an untrusted client payload before persisting a {@link ChannelSubscriptionConfig}.
 * Fails closed on unknown modes, non-array ID lists, oversized arrays, or invalid ID entries.
 */
export function ValidateChannelSubscriptionConfig(raw: unknown): ChannelSubscriptionValidationResult {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { Valid: false, Errors: ['Channel subscription configuration must be a JSON object.'] };
  }
  const obj = raw as Record<string, unknown>;
  const errors: string[] = [];

  const rawMode = obj['Mode'] ?? obj['mode'];
  if (!isValidMode(rawMode)) {
    errors.push(
      `Invalid Mode '${String(rawMode)}'. Expected 'all_except_suppressed', 'selected_only', or 'none'.`,
    );
  }

  const rawFilterMode = obj['FilterMode'] ?? obj['filterMode'];
  if (rawFilterMode !== undefined && !isValidFilterMode(rawFilterMode)) {
    errors.push(
      `Invalid FilterMode '${String(rawFilterMode)}'. Expected 'all_messages' or 'mentions_and_participating'.`,
    );
  }

  const validateList = (val: unknown, label: string): string[] => {
    if (val === undefined) {
      return [];
    }
    if (!Array.isArray(val)) {
      errors.push(`${label} must be an array of channel ID strings.`);
      return [];
    }
    if (val.length > MAX_CHANNEL_SUBSCRIPTION_IDS) {
      errors.push(`${label} exceeds the maximum of ${MAX_CHANNEL_SUBSCRIPTION_IDS} channel IDs.`);
      return [];
    }
    const seen = new Set<string>();
    const cleaned: string[] = [];
    for (let i = 0; i < val.length; i++) {
      const entry = val[i];
      if (typeof entry !== 'string' || !entry.trim()) {
        errors.push(`${label}[${i}] must be a non-empty string.`);
        continue;
      }
      const trimmed = entry.trim();
      if (trimmed.length > MAX_CHANNEL_SUBSCRIPTION_ID_LENGTH) {
        errors.push(`${label}[${i}] exceeds ${MAX_CHANNEL_SUBSCRIPTION_ID_LENGTH} characters.`);
        continue;
      }
      if (CONTROL_CHAR_REGEX.test(trimmed)) {
        errors.push(`${label}[${i}] contains invalid control characters.`);
        continue;
      }
      if (!seen.has(trimmed)) {
        seen.add(trimmed);
        cleaned.push(trimmed);
      }
    }
    return cleaned;
  };

  const suppressed = validateList(obj['SuppressedChannelIDs'] ?? obj['suppressedChannelIds'], 'SuppressedChannelIDs');
  const selected = validateList(obj['SelectedChannelIDs'] ?? obj['selectedChannelIds'], 'SelectedChannelIDs');

  if (errors.length > 0) {
    return { Valid: false, Errors: errors };
  }

  return {
    Valid: true,
    Config: {
      Mode: rawMode as ChannelSubscriptionMode,
      SuppressedChannelIDs: suppressed,
      SelectedChannelIDs: selected,
      FilterMode: isValidFilterMode(rawFilterMode) ? rawFilterMode : 'all_messages',
    },
  };
}

/**
 * Pure predicate deciding whether a discovered channel should be synced under `config`.
 * Uses exact trimmed string equality so case-sensitive base64/thread channel identifiers
 * (such as Teams `19:...@thread.tacv2`) never falsely collide.
 */
export function ShouldIncludeChannel(
  channelId: string,
  config: ChannelSubscriptionConfig | null | undefined,
): boolean {
  const trimmed = (channelId ?? '').trim();
  if (!trimmed) {
    return false;
  }
  if (!config) {
    return false;
  }
  switch (config.Mode) {
    case 'none':
      return false;
    case 'all_except_suppressed': {
      for (const suppressed of config.SuppressedChannelIDs) {
        if (suppressed.trim() === trimmed) {
          return false;
        }
      }
      return true;
    }
    case 'selected_only': {
      for (const selected of config.SelectedChannelIDs) {
        if (selected.trim() === trimmed) {
          return true;
        }
      }
      return false;
    }
    default:
      return false;
  }
}

/**
 * Return a new {@link ChannelSubscriptionConfig} with a single channel toggled on or off:
 * - In `'all_except_suppressed'`: unchecking adds to `SuppressedChannelIDs`; checking removes from it.
 * - In `'selected_only'`: checking adds to `SelectedChannelIDs`; unchecking removes from it.
 * - In `'none'`: returns a normalized copy without altering lists.
 */
export function ToggleChannelInSubscription(
  config: ChannelSubscriptionConfig,
  channelId: string,
  included: boolean,
): ChannelSubscriptionConfig {
  const normalized = NormalizeChannelSubscriptionConfig(config);
  const trimmed = channelId.trim();
  if (!trimmed || normalized.Mode === 'none') {
    return normalized;
  }
  if (normalized.Mode === 'all_except_suppressed') {
    const nextSuppressed = normalized.SuppressedChannelIDs.filter((id) => id !== trimmed);
    if (!included && nextSuppressed.length < MAX_CHANNEL_SUBSCRIPTION_IDS) {
      nextSuppressed.push(trimmed);
    }
    return {
      ...normalized,
      SuppressedChannelIDs: nextSuppressed,
    };
  }
  const nextSelected = normalized.SelectedChannelIDs.filter((id) => id !== trimmed);
  if (included && nextSelected.length < MAX_CHANNEL_SUBSCRIPTION_IDS) {
    nextSelected.push(trimmed);
  }
  return {
    ...normalized,
    SelectedChannelIDs: nextSelected,
  };
}

/** Serialize a normalized {@link ChannelSubscriptionConfig} to canonical JSON. */
export function SerializeChannelSubscriptionConfig(config: ChannelSubscriptionConfig): string {
  return JSON.stringify(NormalizeChannelSubscriptionConfig(config));
}

/** Parse a {@link ChannelSubscriptionConfig} from an account's `SyncPolicyJSON`. */
export function ParseChannelSubscriptionFromSyncPolicy(
  syncPolicyJson: string | null | undefined,
): ChannelSubscriptionConfig {
  if (!syncPolicyJson || !syncPolicyJson.trim()) {
    return CreateDefaultChannelSubscriptionConfig();
  }
  try {
    const parsed: unknown = JSON.parse(syncPolicyJson);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return CreateDefaultChannelSubscriptionConfig();
    }
    const obj = parsed as Record<string, unknown>;
    const rawSub = obj['channelSubscription'] ?? obj['ChannelSubscription'];
    return NormalizeChannelSubscriptionConfig(rawSub);
  } catch {
    return CreateDefaultChannelSubscriptionConfig();
  }
}

/**
 * Merge a normalized {@link ChannelSubscriptionConfig} into an existing `SyncPolicyJSON` string
 * without losing unrelated account policy keys (such as `syncLookbackDays` or `includedFolders`).
 */
export function MergeChannelSubscriptionIntoSyncPolicy(
  syncPolicyJson: string | null | undefined,
  config: ChannelSubscriptionConfig,
): string {
  let existingObj: Record<string, unknown> = {};
  if (syncPolicyJson && syncPolicyJson.trim()) {
    try {
      const parsed: unknown = JSON.parse(syncPolicyJson);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        existingObj = { ...(parsed as Record<string, unknown>) };
      }
    } catch {
      existingObj = {};
    }
  }
  delete existingObj['ChannelSubscription'];
  existingObj['channelSubscription'] = NormalizeChannelSubscriptionConfig(config);
  return JSON.stringify(existingObj);
}

/** Compare two {@link ChannelSubscriptionConfig} objects for semantic equality. */
export function ChannelSubscriptionConfigsEqual(
  a: ChannelSubscriptionConfig,
  b: ChannelSubscriptionConfig,
): boolean {
  const na = NormalizeChannelSubscriptionConfig(a);
  const nb = NormalizeChannelSubscriptionConfig(b);
  if (na.Mode !== nb.Mode || na.FilterMode !== nb.FilterMode) {
    return false;
  }
  const sameSet = (left: readonly string[], right: readonly string[]): boolean => {
    if (left.length !== right.length) return false;
    const set = new Set(left);
    return right.every((item) => set.has(item));
  };
  return (
    sameSet(na.SuppressedChannelIDs, nb.SuppressedChannelIDs) &&
    sameSet(na.SelectedChannelIDs, nb.SelectedChannelIDs)
  );
}

/** Format a concise human-readable summary of a channel subscription for account rows. */
export function FormatChannelSubscriptionSummary(
  config: ChannelSubscriptionConfig | null | undefined,
): string {
  const norm = NormalizeChannelSubscriptionConfig(config);
  const filterSuffix = norm.FilterMode === 'mentions_and_participating' ? ' · @mentions & threads' : '';
  switch (norm.Mode) {
    case 'none':
      return 'Channels off';
    case 'all_except_suppressed': {
      const suppressedCount = norm.SuppressedChannelIDs.length;
      const base =
        suppressedCount > 0
          ? `All channels (${suppressedCount} suppressed)`
          : 'All channels';
      return `${base}${filterSuffix}`;
    }
    case 'selected_only': {
      const count = norm.SelectedChannelIDs.length;
      const base = count === 1 ? '1 channel selected' : `${count} channels selected`;
      return `${base}${filterSuffix}`;
    }
  }
}
