import path from 'node:path';
import { UUIDsEqual } from '@memberjunction/global';
import type { MJInboxMessageEntity } from '@memberjunction/core-entities';
import {
  CompareSlackTs,
  type LocalJsonMailboxState,
  type LocalJsonStoredEvent,
  type LocalJsonStoredMessage,
  type LocalJsonStoredSlackChannel,
  type LocalJsonStoredSlackMessage,
  type LocalJsonStoredTeamsChat,
  type LocalJsonStoredTeamsMessage,
} from '@memberjunction/communication-engine';
import {
  DEFAULT_MAX_OUTBOUND_ATTACHMENT_BYTES,
  DEFAULT_MAX_OUTBOUND_ATTACHMENT_COUNT,
  DetectMeetingJoinProvider,
  InferAttachmentMimeType,
  ExtractMeetingJoinUrlFromText,
  ValidateSafeMeetingJoinUrl,
  type InboxMeetingInviteModel,
  type InboxMeetingResponseStatus,
} from '@memberjunction/inbox-core';
import type { InboxRecipient } from '../crypto/inbox-crypto.js';
import {
  ExtractGoogleChatSpaceId,
  ExtractGoogleChatThreadId,
} from './google-chat-helpers.js';
import type { InboxChannelCapabilities, InboxComposeTarget, PersistedInboxAttachmentMetadata } from './base-channel-provider.js';
import { ClassifyRecipientsServerSide } from './base-channel-provider.js';

/** Virtual source kinds supported by {@link LocalJsonMultiSourceInboxProvider}. */
export type LocalJsonVirtualSourceKind = 'Email' | 'Calendar' | 'Slack' | 'Teams';

/** Parsed safe options from `MJ: Inbox Accounts.SyncPolicyJSON` (never includes `mockDir`). */
export interface SafeLocalJsonSyncPolicy {
  PersistWrites: boolean;
  FixtureFilePath: string | null;
  EnabledSources: ReadonlySet<LocalJsonVirtualSourceKind>;
}

/** Normalized sync payload shared with `base-channel-provider.ts`. */
export interface LocalJsonNormalizedItem {
  ProviderThreadID: string;
  ProviderMessageID: string;
  InternetMessageID?: string | null;
  SourceChannelKind: MJInboxMessageEntity['SourceChannelKind'];
  Direction: MJInboxMessageEntity['Direction'];
  SenderName?: string | null;
  SenderAddress?: string | null;
  Recipients: InboxRecipient[];
  Subject: string;
  BodyPlainText: string;
  BodyHTML?: string | null;
  Attachments?: PersistedInboxAttachmentMetadata[];
  SentAt?: Date | null;
  ReceivedAt?: Date | null;
  IsRead: boolean;
  IsArchived?: boolean;
  ExtraMetadata?: Record<string, unknown>;
  SourceTags?: string[];
  CursorTimestampMs: number | null;
}

const ALL_LOCAL_SOURCES: ReadonlyArray<LocalJsonVirtualSourceKind> = ['Email', 'Calendar', 'Slack', 'Teams'];

/**
 * Parse safe `LocalJsonMultiSource` options from `SyncPolicyJSON` while strictly enforcing
 * the N-2 invariant: `mockDir` is ALWAYS ignored, and `FixtureFile` must be a safe basename
 * inside `configuredDir` with no traversal segments.
 */
export function ParseSafeLocalJsonSyncPolicy(
  syncPolicyJson: string | null | undefined,
  configuredDir: string,
): SafeLocalJsonSyncPolicy {
  let persistWrites = true;
  let fixtureFilePath: string | null = null;
  let enabledSources = new Set<LocalJsonVirtualSourceKind>(ALL_LOCAL_SOURCES);

  if (!syncPolicyJson || !syncPolicyJson.trim()) {
    return { PersistWrites: persistWrites, FixtureFilePath: fixtureFilePath, EnabledSources: enabledSources };
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(syncPolicyJson);
  } catch {
    return { PersistWrites: persistWrites, FixtureFilePath: fixtureFilePath, EnabledSources: enabledSources };
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    return { PersistWrites: persistWrites, FixtureFilePath: fixtureFilePath, EnabledSources: enabledSources };
  }

  const obj = parsed as Record<string, unknown>;
  const rawPersist = obj.PersistWrites ?? obj.persistWrites;
  if (typeof rawPersist === 'boolean') {
    persistWrites = rawPersist;
  }

  const rawFixture = obj.FixtureFile ?? obj.fixtureFile;
  if (typeof rawFixture === 'string' && rawFixture.trim().length > 0) {
    fixtureFilePath = resolveSafeFixtureFileInsideDir(configuredDir, rawFixture.trim());
  }

  const rawSources = obj.Sources ?? obj.sources;
  if (Array.isArray(rawSources)) {
    const valid = rawSources.filter((s): s is LocalJsonVirtualSourceKind =>
      s === 'Email' || s === 'Calendar' || s === 'Slack' || s === 'Teams',
    );
    if (valid.length > 0) {
      enabledSources = new Set<LocalJsonVirtualSourceKind>(valid);
    }
  }

  return { PersistWrites: persistWrites, FixtureFilePath: fixtureFilePath, EnabledSources: enabledSources };
}

function resolveSafeFixtureFileInsideDir(configuredDir: string, candidateName: string): string | null {
  if (/[\\/]|\.\./.test(candidateName) || !candidateName.toLowerCase().endsWith('.json')) {
    return null;
  }
  const baseDir = path.resolve(configuredDir);
  const resolved = path.resolve(baseDir, candidateName);
  if (!resolved.startsWith(`${baseDir}${path.sep}`)) {
    return null;
  }
  return resolved;
}

/**
 * Return accurate per-source {@link InboxChannelCapabilities} for Email, Calendar, Slack, or Teams.
 * Uses `CachePolicy: 'EncryptedBodyCache'` with a 90-day retention window (`MaxCacheDays: 90`) to
 * match the seeded first-party cached channels (OutlookGraph, GmailOAuth, TeamsDelegatedChat, Slack,
 * SharedMailbox) so local/fixture runs exercise the exact same cached-body lifecycle while still
 * allowing per-channel `CapabilitiesJSON` overrides to tighten to `'NoCache'`.
 */
export function BuildLocalJsonSourceCapabilities(source: LocalJsonVirtualSourceKind): InboxChannelCapabilities {
  switch (source) {
    case 'Slack':
      return {
        Shape: 'Conversation',
        ConversationModel: 'channel-threaded',
        SupportedReplyModes: ['reply'],
        SupportsRecipientEditing: false,
        SupportsSubjectEditing: false,
        SupportsReactions: true,
        ReactionPalette: ['👍', '❤️', '😂', '🎉', '👀', '🙏'],
        SupportsQuoteReply: true,
        SupportsRichHtml: false,
        SupportsThreads: true,
        ReadState: { Granularity: 'Cursor', Bidirectional: true, CanRewind: true },
        SupportsDraftSync: false,
        SupportsAttachments: true,
        SupportsOutboundAttachments: false,
        SupportsCalendar: false,
        SupportsSharedMailbox: true,
        EditableMessages: true,
        PushTransport: 'Native',
        CachePolicy: 'EncryptedBodyCache',
        MaxCacheDays: 90,
        DeletionSemantics: 'NativeSoftDelete',
        ExternalAudienceAware: true,
        SupportsProviderSearch: true,
        SupportsSnoozeFolderMirror: false,
        SupportsArchive: false,
        SupportsDelete: false,
        SupportsTrash: false,
        SupportsRestoreFromTrash: false,
        SupportsEmptyTrash: false,
      };
    case 'Teams':
      return {
        Shape: 'Conversation',
        ConversationModel: 'chat-stream',
        SupportedReplyModes: ['reply'],
        SupportsRecipientEditing: false,
        SupportsSubjectEditing: false,
        SupportsReactions: true,
        ReactionPalette: ['👍', '❤️', '😂', '😮', '😢', '😡'],
        SupportsQuoteReply: true,
        SupportsRichHtml: true,
        SupportsThreads: true,
        ReadState: { Granularity: 'Chat', ToSource: 'Supported', FromSource: 'Poll' },
        SupportsDraftSync: false,
        SupportsAttachments: true,
        SupportsOutboundAttachments: false,
        SupportsCalendar: false,
        SupportsSharedMailbox: false,
        EditableMessages: true,
        PushTransport: 'Native',
        CachePolicy: 'EncryptedBodyCache',
        MaxCacheDays: 90,
        DeletionSemantics: 'NativeSoftDelete',
        ExternalAudienceAware: true,
        SupportsProviderSearch: true,
        SupportsSnoozeFolderMirror: false,
        SupportsArchive: false,
        SupportsDelete: false,
        SupportsTrash: false,
        SupportsRestoreFromTrash: false,
        SupportsEmptyTrash: false,
      };
    case 'Calendar':
      return {
        Shape: 'Mail',
        ConversationModel: 'email-threaded',
        SupportedReplyModes: ['reply', 'reply-all', 'forward'],
        SupportsRecipientEditing: true,
        SupportsSubjectEditing: true,
        SupportsReactions: false,
        ReactionPalette: [],
        SupportsQuoteReply: true,
        SupportsRichHtml: false,
        SupportsThreads: false,
        ReadState: { Granularity: 'Message', Bidirectional: true },
        SupportsDraftSync: false,
        SupportsAttachments: false,
        SupportsOutboundAttachments: false,
        SupportsCalendar: true,
        SupportsSharedMailbox: true,
        EditableMessages: true,
        PushTransport: 'Native',
        CachePolicy: 'EncryptedBodyCache',
        MaxCacheDays: 90,
        DeletionSemantics: 'NativeSoftDelete',
        ExternalAudienceAware: true,
        SupportsProviderSearch: true,
        SupportsSnoozeFolderMirror: false,
        SupportsArchive: true,
        SupportsDelete: false,
        SupportsTrash: false,
        SupportsRestoreFromTrash: false,
        SupportsEmptyTrash: false,
      };
    case 'Email':
    default:
      return {
        Shape: 'Mail',
        ConversationModel: 'email-threaded',
        SupportedReplyModes: ['reply', 'reply-all', 'forward'],
        SupportsRecipientEditing: true,
        SupportsSubjectEditing: true,
        SupportsReactions: false,
        ReactionPalette: [],
        SupportsQuoteReply: true,
        SupportsRichHtml: true,
        SupportsThreads: true,
        ReadState: { Granularity: 'Message', Bidirectional: true },
        SupportsDraftSync: true,
        SupportsAttachments: true,
        SupportsOutboundAttachments: true,
        MaxAttachmentSizeBytes: DEFAULT_MAX_OUTBOUND_ATTACHMENT_BYTES,
        MaxAttachmentCount: DEFAULT_MAX_OUTBOUND_ATTACHMENT_COUNT,
        SupportsCalendar: true,
        SupportsSharedMailbox: true,
        EditableMessages: true,
        PushTransport: 'Native',
        CachePolicy: 'EncryptedBodyCache',
        MaxCacheDays: 90,
        DeletionSemantics: 'NativeSoftDelete',
        ExternalAudienceAware: true,
        SupportsProviderSearch: true,
        SupportsSourceTags: true,
        SupportsSourceCorrelationMetadata: true,
        SupportsSnoozeFolderMirror: true,
        SupportsArchive: true,
        SupportsDelete: true,
        SupportsTrash: true,
        SupportsRestoreFromTrash: true,
        SupportsEmptyTrash: true,
      };
  }
}

/**
 * Convert all enabled virtual sources (`Email`, `Calendar`, `Slack`, `Teams`) from a
 * {@link LocalJsonMailboxState} into chronologically ordered {@link LocalJsonNormalizedItem}s.
 */
export function CollectLocalJsonMultiSourceItems(
  state: LocalJsonMailboxState,
  mailbox: string,
  internalDomains: ReadonlyArray<string>,
  enabledSources: ReadonlySet<LocalJsonVirtualSourceKind>,
): LocalJsonNormalizedItem[] {
  const items: LocalJsonNormalizedItem[] = [];
  if (enabledSources.has('Email')) {
    items.push(...mapEmailMessages(state.Messages ?? [], internalDomains));
  }
  if (enabledSources.has('Calendar')) {
    items.push(...mapCalendarEvents(state.Events ?? [], mailbox, internalDomains));
  }
  if (enabledSources.has('Slack')) {
    items.push(...mapSlackMessages(state.SlackChannels ?? [], state.SlackMessages ?? [], mailbox, internalDomains));
  }
  if (enabledSources.has('Teams')) {
    items.push(...mapTeamsMessages(state.TeamsChats ?? [], state.TeamsMessages ?? [], mailbox, internalDomains));
  }
  return items.sort((a, b) => {
    const aMs = a.CursorTimestampMs ?? 0;
    const bMs = b.CursorTimestampMs ?? 0;
    return aMs - bMs;
  });
}

function mapEmailMessages(
  messages: ReadonlyArray<LocalJsonStoredMessage>,
  internalDomains: ReadonlyArray<string>,
): LocalJsonNormalizedItem[] {
  const out: LocalJsonNormalizedItem[] = [];
  for (const m of messages) {
    if (!m.ID?.trim() || m.Folder?.toLowerCase() === 'drafts') {
      continue;
    }
    const recipients: InboxRecipient[] = [];
    const toList = m.ToRecipients?.length ? m.ToRecipients : m.To ? [m.To] : [];
    for (const addr of toList) {
      if (addr.trim()) recipients.push({ Address: addr.trim(), Role: 'To', IsExternal: false });
    }
    for (const addr of m.CCRecipients ?? []) {
      if (addr.trim()) recipients.push({ Address: addr.trim(), Role: 'CC', IsExternal: false });
    }
    for (const addr of m.BCCRecipients ?? []) {
      if (addr.trim()) recipients.push({ Address: addr.trim(), Role: 'BCC', IsExternal: false });
    }
    const tsIso = m.ReceivedAt || m.SentAt || m.CreatedAt;
    const ms = Date.parse(tsIso);
    const eventDate = Number.isFinite(ms) ? new Date(ms) : new Date();
    const rawRecord = m as unknown as {
      Categories?: unknown;
      categories?: unknown;
      Tags?: unknown;
      tags?: unknown;
    };
    const rawTagList = Array.isArray(rawRecord.Categories)
      ? rawRecord.Categories
      : Array.isArray(rawRecord.categories)
        ? rawRecord.categories
        : Array.isArray(rawRecord.Tags)
          ? rawRecord.Tags
          : Array.isArray(rawRecord.tags)
            ? rawRecord.tags
            : null;
    const sourceTags = rawTagList
      ? rawTagList.filter((t): t is string => typeof t === 'string' && t.trim().length > 0).map((t) => t.trim())
      : [];
    out.push({
      ProviderThreadID: m.ThreadID?.trim() || m.ID,
      ProviderMessageID: m.ID,
      InternetMessageID: m.InternetMessageID ?? null,
      SourceChannelKind: 'Email',
      Direction: m.Direction,
      SenderName: m.FromName ?? m.From,
      SenderAddress: m.From,
      Recipients: ClassifyRecipientsServerSide(recipients, internalDomains),
      Subject: m.Subject || '(No Subject)',
      BodyPlainText: m.Body ?? '',
      BodyHTML: m.HTMLBody ?? null,
      ...(m.Attachments && m.Attachments.length > 0
        ? {
            Attachments: m.Attachments.map((a) => ({
              ID: a.ID,
              FileName: a.FileName,
              ContentType: InferAttachmentMimeType(a.FileName, a.ContentType),
              SizeBytes: a.SizeBytes,
              IsInline: false,
              AttachmentKind: 'File' as const,
            })),
          }
        : {}),
      SentAt: m.SentAt ? new Date(m.SentAt) : null,
      ReceivedAt: eventDate,
      IsRead: m.Direction === 'Outbound' ? true : Boolean(m.IsRead),
      IsArchived: Boolean(m.IsArchived || m.Folder?.toLowerCase() === 'archive'),
      ExtraMetadata: {
        source: 'Email',
        folder: m.Folder,
        ...(m.Folder?.trim() ? { sourceFolderId: m.Folder.trim() } : {}),
        isStarred: Boolean(m.IsStarred),
        attachments: (m.Attachments ?? []).map((a) => ({
          id: a.ID,
          fileName: a.FileName,
          contentType: a.ContentType,
          sizeBytes: a.SizeBytes,
        })),
      },
      ...(sourceTags.length > 0 ? { SourceTags: sourceTags } : {}),
      CursorTimestampMs: Number.isFinite(ms) ? ms : null,
    });
  }
  return out;
}

function normalizeIntlSpaces(value: string): string {
  return value.replace(/[\u202f\u00a0]/g, ' ');
}

function resolveValidTimeZone(candidate: string | null | undefined): string {
  const trimmed = candidate?.trim();
  if (!trimmed) return 'UTC';
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: trimmed });
    return trimmed;
  } catch {
    return 'UTC';
  }
}

function getZoneDateKey(date: Date, timeZone: string): string {
  return new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

function getShortTimeZoneLabel(date: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    timeZoneName: 'short',
  }).formatToParts(date);
  return parts.find((p) => p.type === 'timeZoneName')?.value ?? timeZone;
}

/**
 * Format a calendar event start/end window as a human-readable date and time range
 * with an explicit time zone (e.g. `Mon, Dec 28, 2026, 2:00 PM – 3:00 PM UTC`).
 */
export function FormatCalendarEventTimeRange(
  startTime: string,
  endTime: string,
  timeZone?: string | null,
  isAllDay?: boolean,
): string {
  const startDate = new Date(startTime);
  const endDate = new Date(endTime);
  if (Number.isNaN(startDate.getTime()) || Number.isNaN(endDate.getTime())) {
    return `${startTime} – ${endTime}`;
  }
  const tz = resolveValidTimeZone(timeZone);
  const dateFmt = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    weekday: 'short',
    month: 'short',
    day: 'numeric',
    year: 'numeric',
  });
  const startDateStr = normalizeIntlSpaces(dateFmt.format(startDate));
  const endDateStr = normalizeIntlSpaces(dateFmt.format(endDate));
  const sameDay = getZoneDateKey(startDate, tz) === getZoneDateKey(endDate, tz);

  if (isAllDay) {
    const tzLabel = getShortTimeZoneLabel(startDate, tz);
    return sameDay
      ? `${startDateStr} (All day, ${tzLabel})`
      : `${startDateStr} – ${endDateStr} (All day, ${tzLabel})`;
  }

  const timeFmt = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  });
  const endTimeTzFmt = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
    timeZoneName: 'short',
  });
  const startTimeStr = normalizeIntlSpaces(timeFmt.format(startDate));
  const endTimeWithTzStr = normalizeIntlSpaces(endTimeTzFmt.format(endDate));
  return sameDay
    ? `${startDateStr}, ${startTimeStr} – ${endTimeWithTzStr}`
    : `${startDateStr}, ${startTimeStr} – ${endDateStr}, ${endTimeWithTzStr}`;
}

/**
 * Resolve raw conflicting event IDs to human-readable subjects from the event bundle,
 * falling back to `another event` when an ID is absent or untitled.
 */
export function FormatCalendarConflictNote(
  conflictIds: ReadonlyArray<string> | undefined,
  subjectByEventId: ReadonlyMap<string, string>,
): string {
  if (!conflictIds || conflictIds.length === 0) {
    return '';
  }
  const labels: string[] = [];
  const seen = new Set<string>();
  for (const rawId of conflictIds) {
    const key = rawId?.trim().toLowerCase();
    if (!key) continue;
    const label = subjectByEventId.get(key) || 'another event';
    const dedupKey = label.toLowerCase();
    if (!seen.has(dedupKey)) {
      seen.add(dedupKey);
      labels.push(label);
    }
  }
  return labels.length > 0 ? `\nConflict with: ${labels.join(', ')}` : '';
}

function mapCalendarEvents(
  events: ReadonlyArray<LocalJsonStoredEvent>,
  mailbox: string,
  internalDomains: ReadonlyArray<string>,
): LocalJsonNormalizedItem[] {
  const normalizedMailbox = mailbox.trim().toLowerCase();
  const subjectByEventId = new Map<string, string>();
  for (const evt of events) {
    const idKey = evt.ID?.trim().toLowerCase();
    const subject = evt.Subject?.trim();
    if (idKey && subject) {
      subjectByEventId.set(idKey, subject);
    }
  }

  const out: LocalJsonNormalizedItem[] = [];
  for (const evt of events) {
    if (!evt.ID?.trim() || evt.IsCancelled) {
      continue;
    }
    const isOutbound = evt.Organizer.trim().toLowerCase() === normalizedMailbox;
    const recipients: InboxRecipient[] = evt.Attendees
      .filter((a) => a.Email.trim().length > 0)
      .map((a) => ({
        Address: a.Email.trim(),
        Name: a.Name,
        Role: a.Required ? ('To' as const) : ('CC' as const),
        IsExternal: false,
      }));
    const tsIso = evt.LastModified || evt.StartTime;
    const ms = Date.parse(tsIso);
    const eventDate = Number.isFinite(ms) ? new Date(ms) : new Date();
    const timeRange = FormatCalendarEventTimeRange(evt.StartTime, evt.EndTime, evt.TimeZone, evt.IsAllDay);
    const conflictNote = FormatCalendarConflictNote(evt.ConflictsWithEventIDs, subjectByEventId);
    const locationLine = evt.Location ? `\nLocation: ${evt.Location}` : '';
    const bodyText = `Calendar Event: ${timeRange}${locationLine}${conflictNote}\n\n${evt.Body ?? ''}`.trim();

    const explicitJoinUrl = ValidateSafeMeetingJoinUrl(evt.OnlineMeetingUrl);
    const joinMatch =
      !explicitJoinUrl
        ? (ExtractMeetingJoinUrlFromText(evt.Location) ?? ExtractMeetingJoinUrlFromText(evt.Body))
        : null;
    const resolvedJoinUrl = explicitJoinUrl ?? joinMatch?.JoinUrl;
    const mapLocalRsvpStatus = (raw: string | undefined): InboxMeetingResponseStatus => {
      switch ((raw ?? '').trim().toLowerCase()) {
        case 'accepted':
          return 'Accepted';
        case 'tentative':
        case 'tentativelyaccepted':
          return 'Tentative';
        case 'declined':
          return 'Declined';
        default:
          return 'NotResponded';
      }
    };
    const selfAttendee = evt.Attendees.find(
      (a) => a.Email.trim().toLowerCase() === normalizedMailbox,
    );
    const myStatus: InboxMeetingResponseStatus = isOutbound
      ? 'Organizer'
      : mapLocalRsvpStatus(selfAttendee?.Response);
    const meetingInvite: InboxMeetingInviteModel = {
      EventID: evt.ID,
      ...(evt.ICalUID ? { UID: evt.ICalUID } : {}),
      Title: evt.Subject || '(Calendar Event)',
      StartISO: evt.StartTime,
      EndISO: evt.EndTime,
      ...(evt.TimeZone ? { TimeZone: evt.TimeZone } : {}),
      ...(evt.IsAllDay ? { IsAllDay: true } : {}),
      ...(evt.Location ? { Location: evt.Location } : {}),
      ...(resolvedJoinUrl
        ? { JoinUrl: resolvedJoinUrl, JoinProvider: DetectMeetingJoinProvider(resolvedJoinUrl) }
        : {}),
      Organizer: { Email: evt.Organizer },
      Attendees: evt.Attendees
        .filter((a) => a.Email.trim().length > 0)
        .map((a) => ({
          ...(a.Name ? { Name: a.Name } : {}),
          Email: a.Email.trim(),
          Type: a.Required ? ('Required' as const) : ('Optional' as const),
          ResponseStatus: mapLocalRsvpStatus(a.Response),
        })),
      MyResponseStatus: myStatus,
      MeetingMessageType: 'Request',
      CanRespond: !isOutbound,
    };

    out.push({
      ProviderThreadID: `cal-${evt.ID}`,
      ProviderMessageID: `cal-${evt.ID}`,
      SourceChannelKind: 'Calendar',
      Direction: isOutbound ? 'Outbound' : 'Inbound',
      SenderName: evt.Organizer,
      SenderAddress: evt.Organizer,
      Recipients: ClassifyRecipientsServerSide(recipients, internalDomains),
      Subject: evt.Subject || '(Calendar Event)',
      BodyPlainText: bodyText,
      BodyHTML: null,
      SentAt: isOutbound ? eventDate : null,
      ReceivedAt: eventDate,
      IsRead: evt.IsRead ?? isOutbound,
      IsArchived: Boolean(evt.IsArchived),
      ExtraMetadata: {
        source: 'Calendar',
        eventId: evt.ID,
        startTime: evt.StartTime,
        endTime: evt.EndTime,
        timeZone: evt.TimeZone,
        location: evt.Location,
        showAs: evt.ShowAs,
        conflictsWithEventIds: evt.ConflictsWithEventIDs ?? [],
        meetingInvite,
      },
      CursorTimestampMs: Number.isFinite(ms) ? ms : null,
    });
  }
  return out;
}

function mapSlackMessages(
  channels: ReadonlyArray<LocalJsonStoredSlackChannel>,
  messages: ReadonlyArray<LocalJsonStoredSlackMessage>,
  mailbox: string,
  internalDomains: ReadonlyArray<string>,
): LocalJsonNormalizedItem[] {
  const normalizedMailbox = mailbox.trim().toLowerCase();
  const channelById = new Map<string, LocalJsonStoredSlackChannel>(channels.map((c) => [c.ID, c]));
  const out: LocalJsonNormalizedItem[] = [];

  for (const msg of messages) {
    if (!msg.ID?.trim() || !msg.ChannelID?.trim()) {
      continue;
    }
    const channel = channelById.get(msg.ChannelID);
    const isOutbound = msg.SenderEmail.trim().toLowerCase() === normalizedMailbox;
    const recipients: InboxRecipient[] = (channel?.Participants ?? [])
      .filter((p) => p.Email.trim().toLowerCase() !== msg.SenderEmail.trim().toLowerCase())
      .map((p) => ({
        Address: p.Email.trim(),
        Name: p.Name ?? p.Handle,
        Role: 'To' as const,
        IsExternal: false,
      }));
    const ms = Date.parse(msg.CreatedAt);
    const eventDate = Number.isFinite(ms) ? new Date(ms) : new Date();
    const isThreaded = Boolean(msg.ThreadTs && msg.ThreadTs.trim().length > 0);
    // Channel-level LastReadTs applies only to channel-level messages, never to separate threads.
    const readByCursor = Boolean(
      !isThreaded && channel?.LastReadTs && CompareSlackTs(msg.Ts, channel.LastReadTs) <= 0,
    );
    const isRead = msg.IsRead ?? (isOutbound || readByCursor);
    // Threaded messages never inherit channel-level IsArchived, and new unread inbound messages
    // always arrive as Open (IsArchived=false) unless explicitly archived on the message itself.
    const isArchived = isThreaded
      ? Boolean(msg.IsArchived)
      : msg.IsArchived !== undefined
        ? Boolean(msg.IsArchived)
        : Boolean(channel?.IsArchived && (isOutbound || isRead));
    const threadId = isThreaded
      ? `slack-${msg.ChannelID}::${msg.ThreadTs}`
      : `slack-${msg.ChannelID}`;
    const subject = channel
      ? channel.Kind === 'Channel'
        ? `#${channel.Name.replace(/^#/, '')}`
        : `DM: ${channel.Name}`
      : `#${msg.ChannelID}`;

    out.push({
      ProviderThreadID: threadId,
      ProviderMessageID: `slack-${msg.ID}`,
      SourceChannelKind: 'Slack',
      Direction: isOutbound ? 'Outbound' : 'Inbound',
      SenderName: msg.SenderName ?? msg.SenderHandle ?? msg.SenderEmail,
      SenderAddress: msg.SenderEmail,
      Recipients: ClassifyRecipientsServerSide(recipients, internalDomains),
      Subject: subject,
      BodyPlainText: msg.Body ?? '',
      BodyHTML: null,
      SentAt: isOutbound ? eventDate : null,
      ReceivedAt: eventDate,
      IsRead: isRead,
      IsArchived: isArchived,
      ExtraMetadata: {
        source: 'Slack',
        channelId: msg.ChannelID,
        channelName: channel?.Name ?? msg.ChannelID,
        ts: msg.Ts,
        threadTs: msg.ThreadTs ?? null,
        isBusy: Boolean(channel?.IsBusy),
        reactions: msg.Reactions ?? [],
      },
      CursorTimestampMs: Number.isFinite(ms) ? ms : null,
    });
  }
  return out;
}

function mapTeamsMessages(
  chats: ReadonlyArray<LocalJsonStoredTeamsChat>,
  messages: ReadonlyArray<LocalJsonStoredTeamsMessage>,
  mailbox: string,
  internalDomains: ReadonlyArray<string>,
): LocalJsonNormalizedItem[] {
  const normalizedMailbox = mailbox.trim().toLowerCase();
  const chatById = new Map<string, LocalJsonStoredTeamsChat>(chats.map((c) => [c.ID, c]));
  const out: LocalJsonNormalizedItem[] = [];

  for (const msg of messages) {
    if (!msg.ID?.trim() || !msg.ChatID?.trim()) {
      continue;
    }
    const chat = chatById.get(msg.ChatID);
    const isOutbound = msg.SenderEmail.trim().toLowerCase() === normalizedMailbox;
    const recipients: InboxRecipient[] = (chat?.Participants ?? [])
      .filter((p) => p.Email.trim().toLowerCase() !== msg.SenderEmail.trim().toLowerCase())
      .map((p) => ({
        Address: p.Email.trim(),
        Name: p.Name,
        Role: 'To' as const,
        IsExternal: false,
      }));
    const ms = Date.parse(msg.CreatedAt);
    const eventDate = Number.isFinite(ms) ? new Date(ms) : new Date();
    const watermarkMs = chat?.LastReadAt ? Date.parse(chat.LastReadAt) : NaN;
    const readByWatermark = Number.isFinite(watermarkMs) && Number.isFinite(ms) && ms <= watermarkMs;
    const isRead = msg.IsRead ?? (isOutbound || readByWatermark);
    // New unread inbound messages appended to an archived Teams chat arrive as Open (IsArchived=false).
    const isArchived =
      msg.IsArchived !== undefined
        ? Boolean(msg.IsArchived)
        : Boolean(chat?.IsArchived && (isOutbound || isRead));
    const subject = chat?.Topic?.trim() || (chat?.ChatType === 'OneOnOne' ? 'Teams 1:1 Chat' : 'Teams Group Chat');

    out.push({
      ProviderThreadID: `teams-${msg.ChatID}`,
      ProviderMessageID: `teams-${msg.ID}`,
      SourceChannelKind: 'Teams',
      Direction: isOutbound ? 'Outbound' : 'Inbound',
      SenderName: msg.SenderName ?? msg.SenderEmail,
      SenderAddress: msg.SenderEmail,
      Recipients: ClassifyRecipientsServerSide(recipients, internalDomains),
      Subject: subject,
      BodyPlainText: msg.Body ?? '',
      BodyHTML: msg.BodyHTML ?? null,
      SentAt: isOutbound ? eventDate : null,
      ReceivedAt: eventDate,
      IsRead: isRead,
      IsArchived: isArchived,
      ExtraMetadata: {
        source: 'Teams',
        chatId: msg.ChatID,
        chatType: chat?.ChatType ?? 'OneOnOne',
        topic: chat?.Topic ?? null,
        replyToMessageId: msg.ReplyToMessageID ?? null,
      },
      CursorTimestampMs: Number.isFinite(ms) ? ms : null,
    });
  }
  return out;
}

/**
 * Parse a `slack-<channelId>` or `slack-<channelId>::<threadTs>` provider thread ID.
 */
export function ParseSlackThreadProviderId(
  threadProviderId: string,
): { ChannelID: string; ThreadTs: string | null } | null {
  if (!threadProviderId.startsWith('slack-')) {
    return null;
  }
  const remainder = threadProviderId.slice('slack-'.length);
  const sepIdx = remainder.indexOf('::');
  if (sepIdx >= 0) {
    return {
      ChannelID: remainder.slice(0, sepIdx),
      ThreadTs: remainder.slice(sepIdx + 2) || null,
    };
  }
  return { ChannelID: remainder, ThreadTs: null };
}

/**
 * Parse a `teams-<chatId>` provider thread ID.
 */
export function ParseTeamsThreadProviderId(threadProviderId: string): string | null {
  if (!threadProviderId.startsWith('teams-')) {
    return null;
  }
  return threadProviderId.slice('teams-'.length) || null;
}

/**
 * Parse a `cal-<eventId>` provider thread ID.
 */
export function ParseCalendarThreadProviderId(threadProviderId: string): string | null {
  if (!threadProviderId.startsWith('cal-')) {
    return null;
  }
  return threadProviderId.slice('cal-'.length) || null;
}

/**
 * Compute the canonical `ProviderThreadID` for a multi-source compose target (`Slack` or `Teams`),
 * or `null` for `Email` compose.
 */
export function BuildComposeTargetProviderThreadId(target: InboxComposeTarget | null | undefined): string | null {
  if (!target || target.Source === 'Email') {
    return null;
  }
  if (target.Source === 'Slack') {
    const channelId = target.ChannelID.trim();
    if (!channelId) return null;
    const threadTs = target.ThreadTs?.trim();
    return threadTs ? `slack-${channelId}::${threadTs}` : `slack-${channelId}`;
  }
  if (target.Source === 'TeamsChannel') {
    const teamId = target.TeamID.trim();
    const channelId = target.ChannelID.trim();
    return teamId && channelId ? `teams-channel-${teamId}::${channelId}` : null;
  }
  if (target.Source === 'GoogleChat') {
    const bareSpace = ExtractGoogleChatSpaceId(target.SpaceID);
    if (!bareSpace) return null;
    const rawThread = target.ThreadID?.trim() || '';
    if (rawThread) {
      const bareThread = ExtractGoogleChatThreadId(rawThread, bareSpace);
      if (!bareThread) return null;
      return `gchat-${bareSpace}::${bareThread}`;
    }
    return `gchat-${bareSpace}`;
  }
  const chatId = target.ChatID.trim();
  return chatId ? `teams-${chatId}` : null;
}

function normalizeEmailKeyList(addresses: ReadonlyArray<string>): string[] {
  const unique = new Set<string>();
  for (const addr of addresses) {
    const cleaned = addr.trim().toLowerCase();
    if (cleaned) unique.add(cleaned);
  }
  return [...unique].sort();
}

/**
 * Compare two recipient lists by their normalized case-insensitive address sets.
 */
export function RecipientAddressSetsEqual(
  left: ReadonlyArray<Pick<InboxRecipient, 'Address'>>,
  right: ReadonlyArray<Pick<InboxRecipient, 'Address'>>,
): boolean {
  const a = normalizeEmailKeyList(left.map((r) => r.Address));
  const b = normalizeEmailKeyList(right.map((r) => r.Address));
  if (a.length !== b.length) return false;
  return a.every((addr, idx) => addr === b[idx]);
}

function buildLiveRecipientsFromParticipants(
  participants: ReadonlyArray<{ Email: string; Name?: string; Handle?: string }>,
  mailbox: string,
  internalDomains: ReadonlyArray<string>,
): InboxRecipient[] {
  const normalizedSelf = mailbox.trim().toLowerCase();
  const seen = new Set<string>();
  const raw: InboxRecipient[] = [];
  for (const p of participants) {
    const email = p.Email.trim();
    const key = email.toLowerCase();
    if (!email || key === normalizedSelf || seen.has(key)) continue;
    seen.add(key);
    raw.push({
      Address: email,
      Name: p.Name ?? p.Handle,
      Role: 'To',
      IsExternal: false,
    });
  }
  return ClassifyRecipientsServerSide(raw, internalDomains);
}

/**
 * Resolve the authoritative live audience for a Calendar RSVP on a Fake Calendar event:
 * - When the mailbox owner is NOT the organizer: the event organizer (normal attendee RSVP).
 * - When the mailbox owner IS the organizer: all non-self event attendees.
 */
export function ResolveLiveCalendarEventAudience(
  state: LocalJsonMailboxState,
  eventId: string,
  mailbox: string,
  internalDomains: ReadonlyArray<string>,
): { Found: boolean; Recipients: InboxRecipient[] } {
  const evt = (state.Events ?? []).find((e) => UUIDsEqual(e.ID, eventId));
  if (!evt) {
    return { Found: false, Recipients: [] };
  }
  const normalizedSelf = mailbox.trim().toLowerCase();
  const organizerEmail = (evt.Organizer ?? '').trim();
  const organizerKey = organizerEmail.toLowerCase();

  if (organizerEmail && organizerKey !== normalizedSelf) {
    const organizerAttendee = (evt.Attendees ?? []).find(
      (a) => a.Email.trim().toLowerCase() === organizerKey,
    );
    return {
      Found: true,
      Recipients: ClassifyRecipientsServerSide(
        [
          {
            Address: organizerEmail,
            Name: organizerAttendee?.Name,
            Role: 'To',
            IsExternal: false,
          },
        ],
        internalDomains,
      ),
    };
  }

  const seen = new Set<string>();
  const raw: InboxRecipient[] = [];
  for (const attendee of evt.Attendees ?? []) {
    const email = attendee.Email.trim();
    const key = email.toLowerCase();
    if (!email || key === normalizedSelf || seen.has(key)) continue;
    seen.add(key);
    raw.push({
      Address: email,
      Name: attendee.Name,
      Role: attendee.Required ? 'To' : 'CC',
      IsExternal: false,
    });
  }
  return {
    Found: true,
    Recipients: ClassifyRecipientsServerSide(raw, internalDomains),
  };
}

/**
 * Resolve the live non-self participant audience of a Fake Slack channel or DM.
 */
export function ResolveLiveSlackChannelAudience(
  state: LocalJsonMailboxState,
  channelId: string,
  mailbox: string,
  internalDomains: ReadonlyArray<string>,
): { Found: boolean; Recipients: InboxRecipient[] } {
  const channel = (state.SlackChannels ?? []).find((c) => UUIDsEqual(c.ID, channelId));
  if (!channel) {
    return { Found: false, Recipients: [] };
  }
  return {
    Found: true,
    Recipients: buildLiveRecipientsFromParticipants(channel.Participants ?? [], mailbox, internalDomains),
  };
}

/**
 * Resolve the live non-self participant audience of a Fake Teams 1:1 or group chat.
 */
export function ResolveLiveTeamsChatAudience(
  state: LocalJsonMailboxState,
  chatId: string,
  mailbox: string,
  internalDomains: ReadonlyArray<string>,
): { Found: boolean; Recipients: InboxRecipient[] } {
  const chat = (state.TeamsChats ?? []).find((c) => UUIDsEqual(c.ID, chatId));
  if (!chat) {
    return { Found: false, Recipients: [] };
  }
  return {
    Found: true,
    Recipients: buildLiveRecipientsFromParticipants(chat.Participants ?? [], mailbox, internalDomains),
  };
}

/**
 * Find a DIFFERENT Fake Slack channel/DM whose live non-self participant set exactly equals
 * `requestedRecipients` (never returning `sourceChannelId`).
 */
export function FindMatchingSlackForwardChannel(
  state: LocalJsonMailboxState,
  sourceChannelId: string,
  mailbox: string,
  requestedRecipients: ReadonlyArray<Pick<InboxRecipient, 'Address'>>,
): LocalJsonStoredSlackChannel | null {
  const wanted = normalizeEmailKeyList(requestedRecipients.map((r) => r.Address));
  if (wanted.length === 0) return null;
  const normalizedSelf = mailbox.trim().toLowerCase();
  for (const ch of state.SlackChannels ?? []) {
    if (UUIDsEqual(ch.ID, sourceChannelId)) continue;
    const members = normalizeEmailKeyList(
      (ch.Participants ?? []).map((p) => p.Email).filter((e) => e.trim().toLowerCase() !== normalizedSelf),
    );
    if (members.length === wanted.length && members.every((m, idx) => m === wanted[idx])) {
      return ch;
    }
  }
  return null;
}

/**
 * Find a DIFFERENT Fake Teams chat whose live non-self participant set exactly equals
 * `requestedRecipients` (never returning `sourceChatId`).
 */
export function FindMatchingTeamsForwardChat(
  state: LocalJsonMailboxState,
  sourceChatId: string,
  mailbox: string,
  requestedRecipients: ReadonlyArray<Pick<InboxRecipient, 'Address'>>,
): LocalJsonStoredTeamsChat | null {
  const wanted = normalizeEmailKeyList(requestedRecipients.map((r) => r.Address));
  if (wanted.length === 0) return null;
  const normalizedSelf = mailbox.trim().toLowerCase();
  for (const chat of state.TeamsChats ?? []) {
    if (UUIDsEqual(chat.ID, sourceChatId)) continue;
    const members = normalizeEmailKeyList(
      (chat.Participants ?? []).map((p) => p.Email).filter((e) => e.trim().toLowerCase() !== normalizedSelf),
    );
    if (members.length === wanted.length && members.every((m, idx) => m === wanted[idx])) {
      return chat;
    }
  }
  return null;
}
