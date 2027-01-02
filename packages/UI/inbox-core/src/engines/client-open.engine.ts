/**
 * Pure L0 2-tier "Open in Native Client" resolution engine for Unified Inbox.
 *
 * Resolution hierarchy:
 *   Tier 1: `Configuration.ClientOpenDriverClassKey` resolved via the registered
 *           `InboxClientOpenDriverRegistry` (wired in L3A to `MJGlobal.Instance.ClassFactory`
 *           with built-in L0 fallbacks for zero-MJ consumers).
 *   Tier 2: Declarative `Configuration.NativeOpenUrlTemplate` and `Configuration.WebOpenUrlTemplate`
 *           interpolation against thread/message external metadata.
 *   Security: Every emitted URL is strictly validated against {@link ALLOWED_INBOX_CLIENT_OPEN_SCHEMES}
 *             (`https:`, `msteams:`, `slack:`, `ms-outlook:`, `googlegmail:`, `gchat:`) — all other
 *             schemes (`javascript:`, `data:`, `file:`, `vbscript:`, `http:`, `smb:`, etc.) are rejected.
 *
 * Zero framework, zero DOM, zero MemberJunction runtime dependencies.
 */

import type { InboxChannelTypeModel, InboxThreadModel } from '../types/inbox-models.js';

/**
 * Typed JSON configuration stored on `MJ: Inbox Channel Types.Configuration`.
 * Mirrors `metadata/entities/JSONType-interfaces/InboxChannelTypeConfiguration.ts`.
 */
export interface InboxChannelTypeConfiguration {
  /** Optional ClassFactory driver class key implementing `BaseInboxClientOpenDriver` (Tier 1). */
  ClientOpenDriverClassKey?: string;
  /** Declarative native URI template fallback (Tier 2), e.g. `msteams:/l/message/{{channelId}}/{{rootMessageId}}?groupId={{teamId}}`. */
  NativeOpenUrlTemplate?: string;
  /** Declarative HTTPS web URL template fallback (Tier 2), e.g. `https://app.slack.com/client/{{teamId}}/{{channelId}}`. */
  WebOpenUrlTemplate?: string;
  /** Short user-facing client label displayed on the Open button, e.g. `"Teams"`, `"Outlook"`, `"Slack"`, `"Gmail"`, `"Google Chat"`. */
  ClientOpenLabel?: string;
  /** When true (default when a native URI resolves), primary click prefers opening the native client over the browser. */
  PreferNativeClient?: boolean;
}

/**
 * Provider-agnostic external identifiers surfaced on a thread summary so client-open drivers
 * and URL templates can construct deep links even before full message hydration.
 */
export interface InboxThreadExternalOpenMeta {
  TeamID?: string | null;
  ChannelID?: string | null;
  ChatID?: string | null;
  RootMessageID?: string | null;
  ExternalMessageID?: string | null;
  SpaceID?: string | null;
  ThreadID?: string | null;
  IsDirectMessage?: boolean;
}

/**
 * Context supplied to {@link BaseInboxClientOpenDriver.ResolveOpenTarget} and
 * {@link ResolveInboxClientOpenTarget}.
 */
export interface InboxClientOpenContext {
  ChannelDriverClass?: string | null;
  ChannelDisplayName?: string | null;
  Configuration?: InboxChannelTypeConfiguration | null;
  WebUrl?: string | null;
  ExternalThreadID?: string | null;
  ExternalMessageID?: string | null;
  TeamID?: string | null;
  ChannelID?: string | null;
  ChatID?: string | null;
  RootMessageID?: string | null;
  SpaceID?: string | null;
  ThreadID?: string | null;
  AccountAddress?: string | null;
  IsDirectMessage?: boolean;
}

/**
 * Resolved native and/or browser open target returned by {@link ResolveInboxClientOpenTarget}.
 */
export interface InboxClientOpenTarget {
  /** Validated native client deep-link URI (e.g. `msteams:/l/...`, `slack://channel?...`, `ms-outlook://...`). */
  NativeUrl?: string;
  /** Validated HTTPS browser fallback URL. */
  WebUrl?: string;
  /** Human-facing client label (e.g. `"Teams"`, `"Outlook"`, `"Slack"`, `"Gmail"`, `"Google Chat"`). */
  Label: string;
  /** Whether primary activation should prefer {@link NativeUrl} over {@link WebUrl}. */
  PreferNative: boolean;
}

/**
 * Optional validation constraints passed to {@link ValidateSafeInboxClientOpenUrl}.
 */
export interface InboxClientOpenUrlValidationOptions {
  /** When true, only `https:` URLs are accepted. */
  RequireHttps?: boolean;
  /** When true, only non-`https:` allowlisted native client URI schemes are accepted. */
  RequireNativeScheme?: boolean;
}

/**
 * Resolver callback hook allowing higher layers (e.g. L3A `MJGlobal.Instance.ClassFactory`)
 * to instantiate custom `@RegisterClass(BaseInboxClientOpenDriver, key)` plugins.
 */
export type InboxClientOpenDriverResolver = (
  driverClassKey: string,
) => BaseInboxClientOpenDriver | null;

/**
 * Strict allowlist of safe URI schemes permitted for Unified Inbox "Open in Client" navigation.
 * Shared across L0 core, Web/Angular, Electron IPC allowlists, and Mobile linking.
 */
export const ALLOWED_INBOX_CLIENT_OPEN_SCHEMES: ReadonlySet<string> = new Set<string>([
  'https:',
  'msteams:',
  'slack:',
  'ms-outlook:',
  'googlegmail:',
  'gchat:',
]);

/**
 * Allowlist of non-HTTPS native desktop/mobile client URI schemes permitted for external launch.
 */
export const ALLOWED_INBOX_NATIVE_CLIENT_SCHEMES: ReadonlySet<string> = new Set<string>([
  'msteams:',
  'slack:',
  'ms-outlook:',
  'googlegmail:',
  'gchat:',
]);

const MAX_INBOX_CLIENT_OPEN_URL_LENGTH = 4096; // caps deep-link URI length to guard against malformed payloads
const CONTROL_CHAR_PATTERN = /[\u0000-\u001F\u007F]/;
const UNRESOLVED_TEMPLATE_TOKEN_PATTERN = /\{\{[^}]*\}\}/;
const TEAMS_WEB_HOSTS: ReadonlySet<string> = new Set<string>([
  'teams.microsoft.com',
  'teams.live.com',
  'teams.cloud.microsoft',
]);

/**
 * Abstract base class for Tier 1 "Open in Native Client" drivers.
 * Custom plugins register subclasses via `@RegisterClass(BaseInboxClientOpenDriver, '<DriverKey>')`
 * and reference `<DriverKey>` in `MJ: Inbox Channel Types.Configuration.ClientOpenDriverClassKey`.
 */
export abstract class BaseInboxClientOpenDriver {
  public abstract ResolveOpenTarget(context: InboxClientOpenContext): InboxClientOpenTarget | null;
}

/**
 * Strictly validate an "Open in Client" URL against {@link ALLOWED_INBOX_CLIENT_OPEN_SCHEMES}.
 * Rejects `javascript:`, `data:`, `file:`, `vbscript:`, `http:`, `smb:`, `cmd:`, control characters,
 * embedded credentials, and unresolved `{{...}}` template placeholders.
 */
export function ValidateSafeInboxClientOpenUrl(
  rawUrl: string | null | undefined,
  options?: InboxClientOpenUrlValidationOptions,
): string | null {
  if (typeof rawUrl !== 'string') {
    return null;
  }
  const trimmed = rawUrl.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_INBOX_CLIENT_OPEN_URL_LENGTH) {
    return null;
  }
  if (CONTROL_CHAR_PATTERN.test(trimmed) || UNRESOLVED_TEMPLATE_TOKEN_PATTERN.test(trimmed)) {
    return null;
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }

  const protocol = parsed.protocol.toLowerCase();
  if (!ALLOWED_INBOX_CLIENT_OPEN_SCHEMES.has(protocol)) {
    return null;
  }
  if (options?.RequireHttps && protocol !== 'https:') {
    return null;
  }
  if (options?.RequireNativeScheme && protocol === 'https:') {
    return null;
  }

  if (protocol === 'https:') {
    if (!parsed.hostname || parsed.username.length > 0 || parsed.password.length > 0) {
      return null;
    }
    return parsed.toString();
  }

  // Native URI scheme: require non-empty host/path/query payload after `<scheme>:` and no embedded creds.
  if (parsed.username.length > 0 || parsed.password.length > 0) {
    return null;
  }
  const afterScheme = trimmed.slice(protocol.length).replace(/^\/+/, '');
  if (afterScheme.length === 0) {
    return null;
  }
  return trimmed;
}

/**
 * Parse a `MJ: Inbox Channel Types.Configuration` value (either a raw JSON string or a pre-parsed object)
 * into a strongly typed {@link InboxChannelTypeConfiguration}, returning `null` when empty or invalid.
 */
export function ParseInboxChannelTypeConfiguration(
  raw: string | InboxChannelTypeConfiguration | null | undefined,
): InboxChannelTypeConfiguration | null {
  if (!raw) {
    return null;
  }
  let record: Record<string, unknown> | null = null;
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!trimmed) {
      return null;
    }
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        record = parsed as Record<string, unknown>;
      }
    } catch {
      return null;
    }
  } else if (typeof raw === 'object' && !Array.isArray(raw)) {
    record = raw as Record<string, unknown>;
  }

  if (!record) {
    return null;
  }

  const out: InboxChannelTypeConfiguration = {};
  if (typeof record['ClientOpenDriverClassKey'] === 'string' && record['ClientOpenDriverClassKey'].trim()) {
    out.ClientOpenDriverClassKey = record['ClientOpenDriverClassKey'].trim();
  }
  if (typeof record['NativeOpenUrlTemplate'] === 'string' && record['NativeOpenUrlTemplate'].trim()) {
    out.NativeOpenUrlTemplate = record['NativeOpenUrlTemplate'].trim();
  }
  if (typeof record['WebOpenUrlTemplate'] === 'string' && record['WebOpenUrlTemplate'].trim()) {
    out.WebOpenUrlTemplate = record['WebOpenUrlTemplate'].trim();
  }
  if (typeof record['ClientOpenLabel'] === 'string' && record['ClientOpenLabel'].trim()) {
    out.ClientOpenLabel = record['ClientOpenLabel'].trim();
  }
  if (typeof record['PreferNativeClient'] === 'boolean') {
    out.PreferNativeClient = record['PreferNativeClient'];
  }

  return Object.keys(out).length > 0 ? out : null;
}

function cleanNonEmpty(value: string | null | undefined): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function parseTeamsChannelIdsFromExternalThread(
  externalThreadId: string | null,
): { TeamID: string | null; ChannelID: string | null; RootMessageID: string | null } {
  if (!externalThreadId) {
    return { TeamID: null, ChannelID: null, RootMessageID: null };
  }
  // Canonical provider format: `teams-channel-<teamId>::<channelId>[::<rootMessageId>[::<messageId>]]`
  if (externalThreadId.startsWith('teams-channel-')) {
    const rest = externalThreadId.slice('teams-channel-'.length);
    const parts = rest.split('::');
    if (parts.length >= 2) {
      return {
        TeamID: cleanNonEmpty(parts[0]),
        ChannelID: cleanNonEmpty(parts[1]),
        RootMessageID: cleanNonEmpty(parts[2]),
      };
    }
    return { TeamID: null, ChannelID: null, RootMessageID: null };
  }
  // Legacy format: `teams-ch:<teamId>:<channelId>:<rootMessageId>` where channelId itself contains a colon (e.g. 19:abc@thread.tacv2).
  if (externalThreadId.startsWith('teams-ch:')) {
    const body = externalThreadId.slice('teams-ch:'.length);
    const firstColon = body.indexOf(':');
    const lastColon = body.lastIndexOf(':');
    if (firstColon <= 0 || lastColon <= firstColon) {
      return { TeamID: null, ChannelID: null, RootMessageID: null };
    }
    const teamId = cleanNonEmpty(body.slice(0, firstColon));
    const channelId = cleanNonEmpty(body.slice(firstColon + 1, lastColon));
    const rootMessageId = cleanNonEmpty(body.slice(lastColon + 1));
    return { TeamID: teamId, ChannelID: channelId, RootMessageID: rootMessageId };
  }
  return { TeamID: null, ChannelID: null, RootMessageID: null };
}

function extractTeamsChannelMessageId(rawId: string | null): string | null {
  const cleaned = cleanNonEmpty(rawId);
  if (!cleaned) {
    return null;
  }
  if (cleaned.startsWith('teams-channel-')) {
    const parts = cleaned.slice('teams-channel-'.length).split('::');
    return cleanNonEmpty(parts[3] ?? parts[2] ?? null);
  }
  return cleaned;
}

function parseTeamsChatIdFromExternalThread(externalThreadId: string | null): string | null {
  if (!externalThreadId) {
    return null;
  }
  if (externalThreadId.startsWith('teams-channel-') || externalThreadId.startsWith('teams-ch:')) {
    return null;
  }
  if (externalThreadId.startsWith('teams-chat-')) {
    return cleanNonEmpty(externalThreadId.slice('teams-chat-'.length));
  }
  if (externalThreadId.startsWith('teams-')) {
    return cleanNonEmpty(externalThreadId.slice('teams-'.length));
  }
  return null;
}

function rewriteTeamsWebUrlToNative(webUrl: string): string | null {
  const safeWeb = ValidateSafeInboxClientOpenUrl(webUrl, { RequireHttps: true });
  if (!safeWeb) {
    return null;
  }
  try {
    const parsed = new URL(safeWeb);
    if (!TEAMS_WEB_HOSTS.has(parsed.hostname.toLowerCase())) {
      return null;
    }
    if (!parsed.pathname.startsWith('/l/')) {
      return null;
    }
    const nativeCandidate = `msteams:${parsed.pathname}${parsed.search}${parsed.hash}`;
    return ValidateSafeInboxClientOpenUrl(nativeCandidate, { RequireNativeScheme: true });
  } catch {
    return null;
  }
}

/**
 * Built-in Tier 1 client-open driver for Microsoft Teams (Chats & Channels).
 * Rewrites `https://teams.microsoft.com/l/...` URLs into `msteams:/l/...` native URIs
 * while preserving the HTTPS URL as the browser fallback.
 */
export class TeamsInboxClientOpenDriver extends BaseInboxClientOpenDriver {
  public ResolveOpenTarget(context: InboxClientOpenContext): InboxClientOpenTarget | null {
    const label = cleanNonEmpty(context.Configuration?.ClientOpenLabel) ?? 'Teams';
    const preferNative = context.Configuration?.PreferNativeClient ?? true;
    const rawWebUrl = ValidateSafeInboxClientOpenUrl(context.WebUrl, { RequireHttps: true });

    if (rawWebUrl) {
      const nativeFromWeb = rewriteTeamsWebUrlToNative(rawWebUrl);
      if (nativeFromWeb) {
        return {
          NativeUrl: nativeFromWeb,
          WebUrl: rawWebUrl,
          Label: label,
          PreferNative: preferNative,
        };
      }
    }

    const parsedChannel = parseTeamsChannelIdsFromExternalThread(cleanNonEmpty(context.ExternalThreadID));
    const parsedFromMsg = parseTeamsChannelIdsFromExternalThread(cleanNonEmpty(context.ExternalMessageID));
    const teamId = cleanNonEmpty(context.TeamID) ?? parsedChannel.TeamID ?? parsedFromMsg.TeamID;
    const channelId = cleanNonEmpty(context.ChannelID) ?? parsedChannel.ChannelID ?? parsedFromMsg.ChannelID;
    const rootMessageId =
      cleanNonEmpty(context.RootMessageID) ??
      parsedChannel.RootMessageID ??
      parsedFromMsg.RootMessageID ??
      extractTeamsChannelMessageId(context.ExternalMessageID ?? null);

    if (teamId && channelId) {
      const pathAndQuery = rootMessageId
        ? `/l/message/${encodeURIComponent(channelId)}/${encodeURIComponent(rootMessageId)}?groupId=${encodeURIComponent(teamId)}`
        : `/l/channel/${encodeURIComponent(channelId)}/General?groupId=${encodeURIComponent(teamId)}`;
      const webUrl = ValidateSafeInboxClientOpenUrl(`https://teams.microsoft.com${pathAndQuery}`, {
        RequireHttps: true,
      });
      const nativeUrl = ValidateSafeInboxClientOpenUrl(`msteams:${pathAndQuery}`, {
        RequireNativeScheme: true,
      });
      if (nativeUrl || webUrl) {
        return {
          ...(nativeUrl ? { NativeUrl: nativeUrl } : {}),
          ...(webUrl ? { WebUrl: webUrl } : {}),
          Label: label,
          PreferNative: preferNative,
        };
      }
    }

    const chatId =
      cleanNonEmpty(context.ChatID) ??
      parseTeamsChatIdFromExternalThread(cleanNonEmpty(context.ExternalThreadID));
    if (chatId) {
      const path = `/l/chat/${encodeURIComponent(chatId)}/conversations`;
      const webUrl = ValidateSafeInboxClientOpenUrl(`https://teams.microsoft.com${path}`, {
        RequireHttps: true,
      });
      const nativeUrl = ValidateSafeInboxClientOpenUrl(`msteams:${path}`, {
        RequireNativeScheme: true,
      });
      if (nativeUrl || webUrl) {
        return {
          ...(nativeUrl ? { NativeUrl: nativeUrl } : {}),
          ...(webUrl ? { WebUrl: webUrl } : {}),
          Label: label,
          PreferNative: preferNative,
        };
      }
    }

    if (rawWebUrl) {
      return {
        WebUrl: rawWebUrl,
        Label: label,
        PreferNative: false,
      };
    }

    return null;
  }
}

function parseSlackIdsFromWebUrl(
  webUrl: string | null,
): { TeamID: string | null; ChannelID: string | null; MessageTs: string | null } {
  if (!webUrl) {
    return { TeamID: null, ChannelID: null, MessageTs: null };
  }
  try {
    const parsed = new URL(webUrl);
    const hostLower = parsed.hostname.toLowerCase();
    const parts = parsed.pathname.split('/').filter(Boolean);
    // https://app.slack.com/client/<teamId>/<channelId>[/<messageTs>]
    if (hostLower === 'app.slack.com' && parts[0] === 'client' && parts.length >= 3) {
      return {
        TeamID: cleanNonEmpty(parts[1]),
        ChannelID: cleanNonEmpty(parts[2]),
        MessageTs: cleanNonEmpty(parts[3]),
      };
    }
    // https://<workspace>.slack.com/archives/<channelId>/p<digits>
    if (hostLower.endsWith('.slack.com') && parts[0] === 'archives' && parts.length >= 2) {
      let msgTs: string | null = null;
      if (parts[2] && /^p\d{16}$/.test(parts[2])) {
        const digits = parts[2].slice(1);
        msgTs = `${digits.slice(0, 10)}.${digits.slice(10)}`;
      }
      return {
        TeamID: null,
        ChannelID: cleanNonEmpty(parts[1]),
        MessageTs: msgTs,
      };
    }
  } catch {
    // ignore malformed URL
  }
  return { TeamID: null, ChannelID: null, MessageTs: null };
}

function parseSlackIdsFromExternalThread(
  externalThreadId: string | null,
): { ChannelID: string | null; ThreadTs: string | null } {
  if (!externalThreadId || !externalThreadId.startsWith('slack-')) {
    return { ChannelID: null, ThreadTs: null };
  }
  const rest = externalThreadId.slice('slack-'.length);
  // Canonical Slack threaded ProviderThreadID format: `slack-<channelId>::<threadTs>`
  const doubleColonIdx = rest.indexOf('::');
  if (doubleColonIdx !== -1) {
    return {
      ChannelID: cleanNonEmpty(rest.slice(0, doubleColonIdx)),
      ThreadTs: cleanNonEmpty(rest.slice(doubleColonIdx + 2)),
    };
  }
  const dashIdx = rest.indexOf('-');
  if (dashIdx === -1) {
    return { ChannelID: cleanNonEmpty(rest), ThreadTs: null };
  }
  return {
    ChannelID: cleanNonEmpty(rest.slice(0, dashIdx)),
    ThreadTs: cleanNonEmpty(rest.slice(dashIdx + 1)),
  };
}

function normalizeSlackMessageTs(rawId: string | null): string | null {
  const cleaned = cleanNonEmpty(rawId);
  if (!cleaned) {
    return null;
  }
  if (/^\d{9,11}\.\d{3,9}$/.test(cleaned)) {
    return cleaned;
  }
  // Slack ProviderMessageID format: slack-<channelId>-<ts>
  const match = /^slack-[^-]+-(\d{9,11}\.\d{3,9})$/.exec(cleaned);
  return match?.[1] ?? null;
}

/**
 * Built-in Tier 1 client-open driver for Slack.
 * Produces `slack://channel?team=...&id=...&message=...` native URIs alongside
 * `https://app.slack.com/client/<team>/<channel>` browser fallbacks.
 */
export class SlackInboxClientOpenDriver extends BaseInboxClientOpenDriver {
  public ResolveOpenTarget(context: InboxClientOpenContext): InboxClientOpenTarget | null {
    const label = cleanNonEmpty(context.Configuration?.ClientOpenLabel) ?? 'Slack';
    const preferNative = context.Configuration?.PreferNativeClient ?? true;
    const safeWebUrl = ValidateSafeInboxClientOpenUrl(context.WebUrl, { RequireHttps: true });
    const fromWeb = parseSlackIdsFromWebUrl(safeWebUrl);
    const fromThread = parseSlackIdsFromExternalThread(cleanNonEmpty(context.ExternalThreadID));

    const teamId = cleanNonEmpty(context.TeamID) ?? fromWeb.TeamID;
    const channelId = cleanNonEmpty(context.ChannelID) ?? fromThread.ChannelID ?? fromWeb.ChannelID;
    const messageTs =
      normalizeSlackMessageTs(context.ExternalMessageID ?? null) ??
      normalizeSlackMessageTs(context.RootMessageID ?? null) ??
      normalizeSlackMessageTs(fromThread.ThreadTs) ??
      fromWeb.MessageTs;

    let nativeUrl: string | undefined;
    if (teamId && channelId) {
      const params = new URLSearchParams({ team: teamId, id: channelId });
      if (messageTs) {
        params.set('message', messageTs);
      }
      const validated = ValidateSafeInboxClientOpenUrl(`slack://channel?${params.toString()}`, {
        RequireNativeScheme: true,
      });
      if (validated) {
        nativeUrl = validated;
      }
    }

    let webUrl: string | undefined = safeWebUrl ?? undefined;
    if (!webUrl && teamId && channelId) {
      const candidate = messageTs
        ? `https://app.slack.com/client/${encodeURIComponent(teamId)}/${encodeURIComponent(channelId)}/${encodeURIComponent(messageTs)}`
        : `https://app.slack.com/client/${encodeURIComponent(teamId)}/${encodeURIComponent(channelId)}`;
      const validated = ValidateSafeInboxClientOpenUrl(candidate, { RequireHttps: true });
      if (validated) {
        webUrl = validated;
      }
    }

    if (!nativeUrl && !webUrl) {
      return null;
    }

    return {
      ...(nativeUrl ? { NativeUrl: nativeUrl } : {}),
      ...(webUrl ? { WebUrl: webUrl } : {}),
      Label: label,
      PreferNative: preferNative,
    };
  }
}

function extractOutlookItemIdFromWebLink(webUrl: string | null): string | null {
  if (!webUrl) {
    return null;
  }
  try {
    const parsed = new URL(webUrl);
    return (
      cleanNonEmpty(parsed.searchParams.get('ItemID')) ??
      cleanNonEmpty(parsed.searchParams.get('itemId')) ??
      cleanNonEmpty(parsed.searchParams.get('itemid'))
    );
  } catch {
    return null;
  }
}

/**
 * Built-in Tier 1 client-open driver for Microsoft Outlook (Graph `webLink` + `ms-outlook://`).
 */
export class OutlookInboxClientOpenDriver extends BaseInboxClientOpenDriver {
  public ResolveOpenTarget(context: InboxClientOpenContext): InboxClientOpenTarget | null {
    const label = cleanNonEmpty(context.Configuration?.ClientOpenLabel) ?? 'Outlook';
    const preferNative = context.Configuration?.PreferNativeClient ?? true;
    const safeWebUrl = ValidateSafeInboxClientOpenUrl(context.WebUrl, { RequireHttps: true });
    const itemId =
      extractOutlookItemIdFromWebLink(safeWebUrl) ??
      cleanNonEmpty(context.ExternalMessageID);

    const webUrl =
      safeWebUrl ??
      (itemId
        ? ValidateSafeInboxClientOpenUrl(
            `https://outlook.office.com/mail/deeplink/read/${encodeURIComponent(itemId)}`,
            { RequireHttps: true },
          )
        : null);

    const nativeUrl = itemId
      ? ValidateSafeInboxClientOpenUrl(
          `ms-outlook://emails/message?id=${encodeURIComponent(itemId)}`,
          { RequireNativeScheme: true },
        )
      : null;

    if (!nativeUrl && !webUrl) {
      return null;
    }

    return {
      ...(nativeUrl ? { NativeUrl: nativeUrl } : {}),
      ...(webUrl ? { WebUrl: webUrl } : {}),
      Label: label,
      PreferNative: preferNative,
    };
  }
}

/**
 * Built-in Tier 1 client-open driver for Gmail (`googlegmail://` + `https://mail.google.com/...`).
 */
export class GmailInboxClientOpenDriver extends BaseInboxClientOpenDriver {
  public ResolveOpenTarget(context: InboxClientOpenContext): InboxClientOpenTarget | null {
    const label = cleanNonEmpty(context.Configuration?.ClientOpenLabel) ?? 'Gmail';
    const preferNative = context.Configuration?.PreferNativeClient ?? true;
    const safeWebUrl = ValidateSafeInboxClientOpenUrl(context.WebUrl, { RequireHttps: true });
    const threadId =
      cleanNonEmpty(context.ThreadID) ??
      cleanNonEmpty(context.ExternalThreadID) ??
      cleanNonEmpty(context.ExternalMessageID);
    const accountAddress = cleanNonEmpty(context.AccountAddress);

    let webUrl = safeWebUrl;
    if (!webUrl && threadId) {
      const candidate = accountAddress
        ? `https://mail.google.com/mail/?authuser=${encodeURIComponent(accountAddress)}#all/${encodeURIComponent(threadId)}`
        : `https://mail.google.com/mail/#all/${encodeURIComponent(threadId)}`;
      webUrl = ValidateSafeInboxClientOpenUrl(candidate, { RequireHttps: true });
    }

    const nativeUrl = threadId
      ? ValidateSafeInboxClientOpenUrl(
          `googlegmail:///mail/u/0/#all/${encodeURIComponent(threadId)}`,
          { RequireNativeScheme: true },
        )
      : null;

    if (!nativeUrl && !webUrl) {
      return null;
    }

    return {
      ...(nativeUrl ? { NativeUrl: nativeUrl } : {}),
      ...(webUrl ? { WebUrl: webUrl } : {}),
      Label: label,
      PreferNative: preferNative,
    };
  }
}

function parseGoogleChatIdsFromExternalThread(
  externalThreadId: string | null,
): { SpaceID: string | null; ThreadID: string | null } {
  if (!externalThreadId) {
    return { SpaceID: null, ThreadID: null };
  }
  const normalized = externalThreadId.startsWith('gchat:')
    ? externalThreadId.slice('gchat:'.length)
    : externalThreadId.startsWith('gchat-')
      ? externalThreadId.slice('gchat-'.length)
      : null;
  if (!normalized) {
    return { SpaceID: null, ThreadID: null };
  }
  // Canonical Google Chat ProviderThreadID format: `gchat-<spaceId>::<threadId>` (or `gchat-<spaceId>`)
  const doubleColonIdx = normalized.indexOf('::');
  if (doubleColonIdx !== -1) {
    const spacePart = cleanNonEmpty(normalized.slice(0, doubleColonIdx).replace(/^spaces\//, ''));
    const rest = normalized.slice(doubleColonIdx + 2);
    // Guard against canonical message IDs (`gchat-<spaceId>::msg::<messageId>`) being parsed as a thread ID.
    const threadPart = rest.startsWith('msg::') ? null : cleanNonEmpty(rest);
    return { SpaceID: spacePart, ThreadID: threadPart };
  }
  const sepIdx = normalized.indexOf(':');
  if (sepIdx === -1) {
    return { SpaceID: cleanNonEmpty(normalized.replace(/^spaces\//, '')), ThreadID: null };
  }
  return {
    SpaceID: cleanNonEmpty(normalized.slice(0, sepIdx).replace(/^spaces\//, '')),
    ThreadID: cleanNonEmpty(normalized.slice(sepIdx + 1)),
  };
}

function parseGoogleChatIdsFromWebUrl(
  webUrl: string | null,
): { SpaceID: string | null; ThreadID: string | null; IsDirectMessage: boolean } {
  if (!webUrl) {
    return { SpaceID: null, ThreadID: null, IsDirectMessage: false };
  }
  try {
    const parsed = new URL(webUrl);
    if (parsed.hostname.toLowerCase() !== 'chat.google.com') {
      return { SpaceID: null, ThreadID: null, IsDirectMessage: false };
    }
    const parts = parsed.pathname.split('/').filter(Boolean);
    if ((parts[0] === 'room' || parts[0] === 'dm') && parts[1]) {
      return {
        SpaceID: cleanNonEmpty(parts[1]),
        ThreadID: cleanNonEmpty(parts[2]),
        IsDirectMessage: parts[0] === 'dm',
      };
    }
  } catch {
    // ignore malformed URL
  }
  return { SpaceID: null, ThreadID: null, IsDirectMessage: false };
}

/**
 * Built-in Tier 1 client-open driver for Google Chat (`gchat://` + `https://chat.google.com/...`).
 */
export class GoogleChatInboxClientOpenDriver extends BaseInboxClientOpenDriver {
  public ResolveOpenTarget(context: InboxClientOpenContext): InboxClientOpenTarget | null {
    const label = cleanNonEmpty(context.Configuration?.ClientOpenLabel) ?? 'Google Chat';
    const preferNative = context.Configuration?.PreferNativeClient ?? false;
    const safeWebUrl = ValidateSafeInboxClientOpenUrl(context.WebUrl, { RequireHttps: true });
    const fromThread = parseGoogleChatIdsFromExternalThread(cleanNonEmpty(context.ExternalThreadID));
    const fromWeb = parseGoogleChatIdsFromWebUrl(safeWebUrl);

    const rawSpaceId = cleanNonEmpty(context.SpaceID) ?? fromThread.SpaceID ?? fromWeb.SpaceID;
    const spaceId = rawSpaceId ? rawSpaceId.replace(/^spaces\//, '') : null;
    const threadId = cleanNonEmpty(context.ThreadID) ?? fromThread.ThreadID ?? fromWeb.ThreadID;
    const isDm = context.IsDirectMessage ?? fromWeb.IsDirectMessage;

    let webUrl = safeWebUrl;
    if (!webUrl && spaceId) {
      const kind = isDm ? 'dm' : 'room';
      const candidate = threadId
        ? `https://chat.google.com/${kind}/${encodeURIComponent(spaceId)}/${encodeURIComponent(threadId)}`
        : `https://chat.google.com/${kind}/${encodeURIComponent(spaceId)}`;
      webUrl = ValidateSafeInboxClientOpenUrl(candidate, { RequireHttps: true });
    }

    const nativeUrl = spaceId
      ? ValidateSafeInboxClientOpenUrl(
          `gchat://${isDm ? 'dm' : 'room'}/${encodeURIComponent(spaceId)}${threadId ? `/${encodeURIComponent(threadId)}` : ''}`,
          { RequireNativeScheme: true },
        )
      : null;

    if (!nativeUrl && !webUrl) {
      return null;
    }

    return {
      ...(nativeUrl ? { NativeUrl: nativeUrl } : {}),
      ...(webUrl ? { WebUrl: webUrl } : {}),
      Label: label,
      PreferNative: preferNative,
    };
  }
}

/**
 * Pure L0 registry of {@link BaseInboxClientOpenDriver} implementations with a priority
 * external resolver hook (wired in L3A to `MJGlobal.Instance.ClassFactory`).
 */
export class InboxClientOpenDriverRegistry {
  private readonly drivers = new Map<string, () => BaseInboxClientOpenDriver>();
  private priorityResolver: InboxClientOpenDriverResolver | null = null;

  public Register(driverClassKey: string, factory: () => BaseInboxClientOpenDriver): void {
    const normalized = driverClassKey.trim();
    if (!normalized) {
      return;
    }
    this.drivers.set(normalized, factory);
  }

  public Unregister(driverClassKey: string): void {
    this.drivers.delete(driverClassKey.trim());
  }

  public Has(driverClassKey: string): boolean {
    return this.drivers.has(driverClassKey.trim());
  }

  /**
   * Register a priority resolver (e.g. `MJGlobal.Instance.ClassFactory`) consulted BEFORE
   * built-in L0 factories so runtime `@RegisterClass(BaseInboxClientOpenDriver, key)` overrides win.
   */
  public SetPriorityResolver(resolver: InboxClientOpenDriverResolver | null): void {
    this.priorityResolver = resolver;
  }

  public Resolve(driverClassKey: string): BaseInboxClientOpenDriver | null {
    const normalized = driverClassKey.trim();
    if (!normalized) {
      return null;
    }
    if (this.priorityResolver) {
      try {
        const external = this.priorityResolver(normalized);
        if (external) {
          return external;
        }
      } catch {
        // Fall through to built-in L0 registry if ClassFactory has no matching registration.
      }
    }
    const factory = this.drivers.get(normalized);
    return factory ? factory() : null;
  }
}

/**
 * Default shared L0 client-open driver registry pre-populated with all built-in provider drivers.
 */
export const DefaultInboxClientOpenDriverRegistry = new InboxClientOpenDriverRegistry();
DefaultInboxClientOpenDriverRegistry.Register('TeamsInboxClientOpenDriver', () => new TeamsInboxClientOpenDriver());
DefaultInboxClientOpenDriverRegistry.Register('SlackInboxClientOpenDriver', () => new SlackInboxClientOpenDriver());
DefaultInboxClientOpenDriverRegistry.Register('OutlookInboxClientOpenDriver', () => new OutlookInboxClientOpenDriver());
DefaultInboxClientOpenDriverRegistry.Register('GmailInboxClientOpenDriver', () => new GmailInboxClientOpenDriver());
DefaultInboxClientOpenDriverRegistry.Register(
  'GoogleChatInboxClientOpenDriver',
  () => new GoogleChatInboxClientOpenDriver(),
);

/**
 * Built-in fallback configurations keyed by `MJ: Inbox Channel Types.DriverClass`, used ONLY
 * when `Configuration` is not explicitly set on the channel type record.
 */
const BUILT_IN_CHANNEL_TYPE_CONFIG_BY_DRIVER: Readonly<Record<string, InboxChannelTypeConfiguration>> = {
  OutlookGraph: {
    ClientOpenDriverClassKey: 'OutlookInboxClientOpenDriver',
    WebOpenUrlTemplate: '{{webUrl}}',
    ClientOpenLabel: 'Outlook',
    PreferNativeClient: true,
  },
  GmailOAuth: {
    ClientOpenDriverClassKey: 'GmailInboxClientOpenDriver',
    WebOpenUrlTemplate: 'https://mail.google.com/mail/#all/{{externalThreadId}}',
    ClientOpenLabel: 'Gmail',
    PreferNativeClient: true,
  },
  TeamsDelegatedChat: {
    ClientOpenDriverClassKey: 'TeamsInboxClientOpenDriver',
    NativeOpenUrlTemplate: 'msteams:/l/chat/{{chatId}}/conversations',
    WebOpenUrlTemplate: 'https://teams.microsoft.com/l/chat/{{chatId}}/conversations',
    ClientOpenLabel: 'Teams',
    PreferNativeClient: true,
  },
  TeamsDelegatedChannels: {
    ClientOpenDriverClassKey: 'TeamsInboxClientOpenDriver',
    NativeOpenUrlTemplate: 'msteams:/l/message/{{channelId}}/{{rootMessageId}}?groupId={{teamId}}',
    WebOpenUrlTemplate: 'https://teams.microsoft.com/l/message/{{channelId}}/{{rootMessageId}}?groupId={{teamId}}',
    ClientOpenLabel: 'Teams',
    PreferNativeClient: true,
  },
  Slack: {
    ClientOpenDriverClassKey: 'SlackInboxClientOpenDriver',
    NativeOpenUrlTemplate: 'slack://channel?team={{teamId}}&id={{channelId}}&message={{externalMessageId}}',
    WebOpenUrlTemplate: 'https://app.slack.com/client/{{teamId}}/{{channelId}}',
    ClientOpenLabel: 'Slack',
    PreferNativeClient: true,
  },
  GoogleChat: {
    ClientOpenDriverClassKey: 'GoogleChatInboxClientOpenDriver',
    WebOpenUrlTemplate: 'https://chat.google.com/room/{{spaceId}}',
    ClientOpenLabel: 'Google Chat',
    PreferNativeClient: false,
  },
};

function buildTemplateTokenMap(context: InboxClientOpenContext): Map<string, string> {
  const parsedTeamsChannel = parseTeamsChannelIdsFromExternalThread(cleanNonEmpty(context.ExternalThreadID));
  const parsedTeamsChatId = parseTeamsChatIdFromExternalThread(cleanNonEmpty(context.ExternalThreadID));
  const parsedSlack = parseSlackIdsFromExternalThread(cleanNonEmpty(context.ExternalThreadID));
  const parsedGChat = parseGoogleChatIdsFromExternalThread(cleanNonEmpty(context.ExternalThreadID));

  const tokens = new Map<string, string>();
  const setIf = (key: string, val: string | null | undefined): void => {
    const cleaned = cleanNonEmpty(val);
    if (cleaned) {
      tokens.set(key.toLowerCase(), cleaned);
    }
  };

  setIf('webUrl', context.WebUrl);
  setIf('externalThreadId', context.ExternalThreadID);
  setIf('externalMessageId', context.ExternalMessageID);
  setIf('teamId', context.TeamID ?? parsedTeamsChannel.TeamID);
  setIf('channelId', context.ChannelID ?? parsedTeamsChannel.ChannelID ?? parsedSlack.ChannelID);
  setIf('chatId', context.ChatID ?? parsedTeamsChatId);
  setIf('rootMessageId', context.RootMessageID ?? parsedTeamsChannel.RootMessageID);
  setIf('spaceId', (context.SpaceID ?? parsedGChat.SpaceID)?.replace(/^spaces\//, '') ?? null);
  setIf('threadId', context.ThreadID ?? parsedSlack.ThreadTs ?? parsedGChat.ThreadID);
  setIf('messageId', context.ExternalMessageID);
  setIf('accountAddress', context.AccountAddress);
  return tokens;
}

/**
 * Interpolate a declarative Tier 2 URL template (e.g. `slack://channel?team={{teamId}}&id={{channelId}}`)
 * using thread/message context values. Returns `null` if any referenced placeholder is missing or if
 * the resulting URL fails {@link ValidateSafeInboxClientOpenUrl}.
 */
export function InterpolateInboxClientOpenTemplate(
  template: string | null | undefined,
  context: InboxClientOpenContext,
  validationOptions?: InboxClientOpenUrlValidationOptions,
): string | null {
  const trimmedTemplate = cleanNonEmpty(template);
  if (!trimmedTemplate) {
    return null;
  }
  const tokens = buildTemplateTokenMap(context);
  let missingPlaceholder = false;
  const interpolated = trimmedTemplate.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_match, rawKey: string) => {
    const keyLower = rawKey.toLowerCase();
    const val = tokens.get(keyLower);
    if (!val) {
      missingPlaceholder = true;
      return `{{${rawKey}}}`;
    }
    // `{{webUrl}}` represents an already-formatted full HTTPS URL; all other tokens are URI-encoded components.
    if (keyLower === 'weburl') {
      return val;
    }
    return encodeURIComponent(val);
  });

  if (missingPlaceholder) {
    return null;
  }
  return ValidateSafeInboxClientOpenUrl(interpolated, validationOptions);
}

function sanitizeClientOpenTarget(
  candidate: InboxClientOpenTarget | null | undefined,
  fallbackLabel: string,
): InboxClientOpenTarget | null {
  if (!candidate) {
    return null;
  }
  const nativeUrl = ValidateSafeInboxClientOpenUrl(candidate.NativeUrl, { RequireNativeScheme: true }) ?? undefined;
  const webUrl = ValidateSafeInboxClientOpenUrl(candidate.WebUrl, { RequireHttps: true }) ?? undefined;
  if (!nativeUrl && !webUrl) {
    return null;
  }
  const label = cleanNonEmpty(candidate.Label) ?? fallbackLabel;
  return {
    ...(nativeUrl ? { NativeUrl: nativeUrl } : {}),
    ...(webUrl ? { WebUrl: webUrl } : {}),
    Label: label,
    PreferNative: Boolean(candidate.PreferNative) && Boolean(nativeUrl),
  };
}

/**
 * Resolve the primary activation URL for an {@link InboxClientOpenTarget} honoring `PreferNative`.
 */
export function ResolvePrimaryInboxClientOpenUrl(
  target: InboxClientOpenTarget | null | undefined,
): string | null {
  if (!target) {
    return null;
  }
  return target.PreferNative
    ? (target.NativeUrl ?? target.WebUrl ?? null)
    : (target.WebUrl ?? target.NativeUrl ?? null);
}

/**
 * 2-tier "Open in Native Client" resolver:
 * 1. **Tier 1 (Driver Plugin):** If `Configuration.ClientOpenDriverClassKey` is set and registered
 *    in `registry` (defaulting to {@link DefaultInboxClientOpenDriverRegistry}, bridged to
 *    `MJGlobal.Instance.ClassFactory` in L3A), instantiate the driver and call `ResolveOpenTarget`.
 * 2. **Tier 2 (Declarative URL Template Fallback):** Interpolate `Configuration.NativeOpenUrlTemplate`
 *    and `Configuration.WebOpenUrlTemplate` against the context.
 * 3. **Safe HTTPS Fallback:** If a validated `context.WebUrl` exists, return it as a browser-only target.
 *
 * All returned URLs are strictly filtered by {@link ValidateSafeInboxClientOpenUrl}.
 */
export function ResolveInboxClientOpenTarget(
  context: InboxClientOpenContext,
  registry: InboxClientOpenDriverRegistry = DefaultInboxClientOpenDriverRegistry,
): InboxClientOpenTarget | null {
  const driverClass = cleanNonEmpty(context.ChannelDriverClass);
  const effectiveConfig: InboxChannelTypeConfiguration | null =
    context.Configuration ??
    (driverClass ? BUILT_IN_CHANNEL_TYPE_CONFIG_BY_DRIVER[driverClass] ?? null : null);

  const fallbackLabel =
    cleanNonEmpty(effectiveConfig?.ClientOpenLabel) ??
    cleanNonEmpty(context.ChannelDisplayName) ??
    'Client';

  const effectiveContext: InboxClientOpenContext = {
    ...context,
    Configuration: effectiveConfig,
  };

  // Tier 1: ClassFactory / registry driver plugin
  const driverKey = cleanNonEmpty(effectiveConfig?.ClientOpenDriverClassKey);
  if (driverKey) {
    const driver = registry.Resolve(driverKey);
    if (driver) {
      const driverTarget = sanitizeClientOpenTarget(
        driver.ResolveOpenTarget(effectiveContext),
        fallbackLabel,
      );
      if (driverTarget) {
        return driverTarget;
      }
    }
  }

  // Tier 2: Declarative NativeOpenUrlTemplate / WebOpenUrlTemplate fallback
  const templateNativeUrl = InterpolateInboxClientOpenTemplate(
    effectiveConfig?.NativeOpenUrlTemplate,
    effectiveContext,
    { RequireNativeScheme: true },
  );
  const templateWebUrl =
    InterpolateInboxClientOpenTemplate(effectiveConfig?.WebOpenUrlTemplate, effectiveContext, {
      RequireHttps: true,
    }) ?? ValidateSafeInboxClientOpenUrl(context.WebUrl, { RequireHttps: true });

  if (templateNativeUrl || templateWebUrl) {
    return sanitizeClientOpenTarget(
      {
        ...(templateNativeUrl ? { NativeUrl: templateNativeUrl } : {}),
        ...(templateWebUrl ? { WebUrl: templateWebUrl } : {}),
        Label: fallbackLabel,
        PreferNative: effectiveConfig?.PreferNativeClient ?? Boolean(templateNativeUrl),
      },
      fallbackLabel,
    );
  }

  return null;
}

/**
 * Extract validated `WebUrl` and provider-agnostic {@link InboxThreadExternalOpenMeta} from a
 * parsed `MJ: Inbox Messages.MetadataJSON` object (shared across server summaries and client hydration).
 */
export function ExtractInboxExternalOpenMetaFromMetadataObject(
  metaObj: Record<string, unknown> | null | undefined,
  providerMessageId?: string | null,
): { WebUrl: string | null; Meta: InboxThreadExternalOpenMeta | null } {
  if (!metaObj || typeof metaObj !== 'object' || Array.isArray(metaObj)) {
    const extMsgId = cleanNonEmpty(providerMessageId);
    return {
      WebUrl: null,
      Meta: extMsgId ? { ExternalMessageID: extMsgId } : null,
    };
  }

  const pickStr = (keys: ReadonlyArray<string>): string | null => {
    for (const k of keys) {
      const val = metaObj[k];
      if (typeof val === 'string' && val.trim().length > 0) {
        return val.trim();
      }
    }
    return null;
  };

  const webUrl =
    ValidateSafeInboxClientOpenUrl(pickStr(['webUrl', 'webLink', 'containerDeepLinkUrl']), {
      RequireHttps: true,
    }) ?? null;

  const teamId = pickStr(['teamsTeamId', 'slackTeamId', 'teamId']);
  const channelId = pickStr(['teamsChannelId', 'slackChannelId', 'channelId']);
  const chatId = pickStr(['teamsChatId', 'chatId']);
  const rootMessageId = pickStr(['teamsRootMessageId', 'rootMessageId']);
  const externalMessageId =
    pickStr(['teamsMessageId', 'slackTs', 'gmailMessageId', 'googleChatMessageId', 'externalMessageId']) ??
    cleanNonEmpty(providerMessageId);
  const rawSpaceId = pickStr(['googleChatSpaceId', 'spaceId']);
  const spaceId = rawSpaceId ? rawSpaceId.replace(/^spaces\//, '') : null;
  const threadId = pickStr(['gmailThreadId', 'slackThreadTs', 'googleChatThreadId', 'threadId']);

  const convKind = pickStr(['conversationKind'])?.toLowerCase() ?? '';
  const gchatSpaceType = pickStr(['googleChatSpaceType'])?.toUpperCase() ?? '';
  const isDirectMessage =
    convKind === 'im' ||
    convKind === 'mpim' ||
    gchatSpaceType === 'DIRECT_MESSAGE' ||
    gchatSpaceType === 'GROUP_CHAT'
      ? true
      : undefined;

  const meta: InboxThreadExternalOpenMeta = {
    ...(teamId ? { TeamID: teamId } : {}),
    ...(channelId ? { ChannelID: channelId } : {}),
    ...(chatId ? { ChatID: chatId } : {}),
    ...(rootMessageId ? { RootMessageID: rootMessageId } : {}),
    ...(externalMessageId ? { ExternalMessageID: externalMessageId } : {}),
    ...(spaceId ? { SpaceID: spaceId } : {}),
    ...(threadId ? { ThreadID: threadId } : {}),
    ...(isDirectMessage !== undefined ? { IsDirectMessage: isDirectMessage } : {}),
  };

  return {
    WebUrl: webUrl,
    Meta: Object.keys(meta).length > 0 ? meta : null,
  };
}

/**
 * Merge two partial {@link InboxThreadExternalOpenMeta} snapshots, filling missing fields on `base`
 * from `incoming` without clobbering already-resolved values.
 */
export function MergeInboxExternalOpenMeta(
  base: InboxThreadExternalOpenMeta | null | undefined,
  incoming: InboxThreadExternalOpenMeta | null | undefined,
): InboxThreadExternalOpenMeta | null {
  if (!base && !incoming) {
    return null;
  }
  const merged: InboxThreadExternalOpenMeta = {
    ...(incoming?.TeamID || base?.TeamID ? { TeamID: base?.TeamID ?? incoming?.TeamID } : {}),
    ...(incoming?.ChannelID || base?.ChannelID ? { ChannelID: base?.ChannelID ?? incoming?.ChannelID } : {}),
    ...(incoming?.ChatID || base?.ChatID ? { ChatID: base?.ChatID ?? incoming?.ChatID } : {}),
    ...(incoming?.RootMessageID || base?.RootMessageID
      ? { RootMessageID: base?.RootMessageID ?? incoming?.RootMessageID }
      : {}),
    ...(incoming?.ExternalMessageID || base?.ExternalMessageID
      ? { ExternalMessageID: base?.ExternalMessageID ?? incoming?.ExternalMessageID }
      : {}),
    ...(incoming?.SpaceID || base?.SpaceID ? { SpaceID: base?.SpaceID ?? incoming?.SpaceID } : {}),
    ...(incoming?.ThreadID || base?.ThreadID ? { ThreadID: base?.ThreadID ?? incoming?.ThreadID } : {}),
    ...(base?.IsDirectMessage !== undefined
      ? { IsDirectMessage: base.IsDirectMessage }
      : incoming?.IsDirectMessage !== undefined
        ? { IsDirectMessage: incoming.IsDirectMessage }
        : {}),
  };
  return Object.keys(merged).length > 0 ? merged : null;
}

/**
 * Convenience L0 builder that constructs an {@link InboxClientOpenContext} from a hydrated or
 * unhydrated {@link InboxThreadModel} and the workspace's {@link InboxChannelTypeModel} catalog.
 */
export function BuildInboxClientOpenContextFromThread(
  thread: InboxThreadModel,
  channelTypes?: ReadonlyArray<InboxChannelTypeModel>,
  accountAddress?: string | null,
): InboxClientOpenContext {
  const matchedChannelType = channelTypes?.find((ct) => {
    if (thread.ChannelTypeID && ct.ID.toLowerCase() === thread.ChannelTypeID.toLowerCase()) {
      return true;
    }
    if (thread.ChannelDriverClass && ct.DriverClass === thread.ChannelDriverClass) {
      return true;
    }
    return false;
  });

  const nonDraftMessages = thread.Messages.filter((m) => !m.IsDraft);
  const latestMessage = nonDraftMessages[nonDraftMessages.length - 1] ?? null;
  const firstMessage = nonDraftMessages[0] ?? null;
  const messageWebUrl =
    cleanNonEmpty(latestMessage?.WebUrl) ??
    cleanNonEmpty(firstMessage?.WebUrl) ??
    null;

  const meta = thread.ExternalOpenMeta ?? null;
  const webUrl =
    cleanNonEmpty(thread.WebUrl) ??
    messageWebUrl ??
    cleanNonEmpty(thread.ContainerDeepLinkUrl) ??
    null;

  return {
    ChannelDriverClass: thread.ChannelDriverClass ?? matchedChannelType?.DriverClass ?? null,
    ChannelDisplayName: thread.ChannelDisplayName ?? matchedChannelType?.DisplayName ?? null,
    Configuration: matchedChannelType?.Configuration ?? null,
    WebUrl: webUrl,
    ExternalThreadID: thread.ProviderThreadID ?? null,
    ExternalMessageID:
      meta?.ExternalMessageID ??
      cleanNonEmpty(latestMessage?.ProviderMessageID) ??
      cleanNonEmpty(firstMessage?.ProviderMessageID) ??
      null,
    TeamID: meta?.TeamID ?? null,
    ChannelID: meta?.ChannelID ?? null,
    ChatID: meta?.ChatID ?? null,
    RootMessageID: meta?.RootMessageID ?? null,
    SpaceID: meta?.SpaceID ?? null,
    ThreadID: meta?.ThreadID ?? null,
    AccountAddress: accountAddress ?? null,
    IsDirectMessage: meta?.IsDirectMessage,
  };
}
