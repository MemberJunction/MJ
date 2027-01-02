/**
 * Pure L0 deterministic fingerprinting helpers for Unified Inbox list rows,
 * thread summaries, hydrated thread details, and workspace thread lists.
 * Zero DOM, Angular, React, or MemberJunction runtime dependencies.
 */

import type {
  InboxAttachmentModel,
  InboxEntityLinkModel,
  InboxMeetingInviteModel,
  InboxMessageModel,
  InboxMessageReactionModel,
  InboxParticipantModel,
  InboxThreadModel,
} from '../types/inbox-models.js';
import { CoalesceInboxConnectedRecords, CollectInboxRecordLinks } from './connected-records.engine.js';
import {
  DecideSurface,
  DEFAULT_BUSY_CHAT_COLLAPSE_THRESHOLD,
  ResolveThreadAttachmentCount,
} from './stream-state.engine.js';

const FNV_OFFSET_SEED_A = 0x811c9dc5; // FNV-1a 32-bit standard offset basis
const FNV_OFFSET_SEED_B = 0x9e3779b9; // secondary golden-ratio seed for dual 32-bit hash collision resistance
const FNV_PRIME_32 = 0x01000193; // FNV-1a 32-bit prime multiplier

/** Compute a compact, deterministic dual-32-bit hash + length token for potentially large text payloads. */
function hashTextPayload(text: string | null | undefined): string {
  if (!text) return '0';
  let h1 = FNV_OFFSET_SEED_A;
  let h2 = FNV_OFFSET_SEED_B;
  for (let i = 0; i < text.length; i++) {
    const ch = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, FNV_PRIME_32);
    h2 = Math.imul(h2 ^ ((ch + i) & 0xffff), FNV_PRIME_32);
  }
  return `${text.length}:${(h1 >>> 0).toString(36)}:${(h2 >>> 0).toString(36)}`;
}

function normalizeIdKey(id: string | null | undefined): string {
  return (id ?? '').trim().toLowerCase();
}

function projectParticipants(
  participants: ReadonlyArray<InboxParticipantModel> | undefined,
): ReadonlyArray<readonly [string, string, string, boolean, string, boolean]> {
  if (!participants || participants.length === 0) return [];
  return participants.map((p) => [
    p.Name ?? '',
    p.Address ?? '',
    p.Role ?? '',
    Boolean(p.IsExternal),
    p.ExternalUserID ?? '',
    Boolean(p.IsSelf),
  ]);
}

function projectEntityLinks(
  links: ReadonlyArray<InboxEntityLinkModel> | undefined,
) {
  if (!links || links.length === 0) return [];
  return links.map((l) => [
    normalizeIdKey(l.ID),
    normalizeIdKey(l.ThreadID),
    normalizeIdKey(l.MessageID),
    normalizeIdKey(l.EntityID),
    l.EntityName ?? '',
    l.RecordID ?? '',
    l.DisplayName ?? '',
    l.MatchedText ?? '',
    l.StartOffset ?? null,
    l.EndOffset ?? null,
    l.State,
    l.Confidence ?? null,
    l.SourceOrigin, l.VisualCategory, l.TargetKind, l.RelationType, l.Rationale,
    l.IsConfirmed, l.IsAIMatched, l.TargetTypeLabel, l.TargetIcon,
    l.StorageAccountID, l.StorageObjectID, l.StoragePath,
    l.Preview ? hashTextPayload(JSON.stringify(l.Preview)) : '',
  ]);
}

function projectAttachments(
  attachments: ReadonlyArray<InboxAttachmentModel> | undefined,
): ReadonlyArray<readonly [string, string, string, number, boolean, string, string, string, number, string, string, string, string]> {
  if (!attachments || attachments.length === 0) return [];
  return attachments.map((a) => [
    (a.ID ?? '').trim(),
    a.FileName ?? '',
    a.ContentType ?? '',
    a.SizeBytes,
    Boolean(a.IsInline),
    normalizeIdKey(a.ContentID),
    a.ScanStatus ?? '',
    normalizeIdKey(a.StoredOnDraftMessageID),
    a.ContentBase64 ? a.ContentBase64.length : 0,
    a.ExternalUrl ?? '',
    a.ThumbnailUrl ?? '',
    a.AttachmentKind ?? '',
    a.SourceLabel ?? '',
  ]);
}

function projectReactions(
  reactions: ReadonlyArray<InboxMessageReactionModel> | undefined,
): ReadonlyArray<
  readonly [
    string,
    string,
    number,
    boolean,
    ReadonlyArray<readonly [string, string, string, boolean, string]>,
  ]
> {
  if (!reactions || reactions.length === 0) return [];
  return reactions.map((r) => [
    r.Emoji,
    r.ReactionType,
    r.Count,
    Boolean(r.ReactedByMe),
    (r.Users ?? []).map((u) => [
      normalizeIdKey(u.ID),
      u.Name ?? '',
      u.Email ?? '',
      Boolean(u.IsSelf),
      u.ReactedAt ?? '',
    ]),
  ]);
}

function projectMeetingInvite(
  invite: InboxMeetingInviteModel | null | undefined,
): unknown {
  if (!invite) return null;
  return [
    invite.EventID ?? '',
    invite.UID ?? '',
    invite.Title,
    invite.StartISO,
    invite.EndISO,
    invite.TimeZone ?? '',
    Boolean(invite.IsAllDay),
    invite.RecurrenceSummary ?? '',
    invite.Location ?? '',
    invite.JoinUrl ?? '',
    invite.JoinProvider ?? '',
    invite.Organizer ? [invite.Organizer.Name ?? '', invite.Organizer.Email] : null,
    invite.Responder ? [invite.Responder.Name ?? '', invite.Responder.Email] : null,
    invite.ResponseVerb ?? '',
    (invite.Attendees ?? []).map((a) => [
      a.Name ?? '',
      a.Email,
      a.Type ?? '',
      a.ResponseStatus ?? '',
    ]),
    invite.MyResponseStatus,
    invite.MeetingMessageType,
    Boolean(invite.CanRespond),
  ];
}

/**
 * Deterministic fingerprint for a single thread row rendered by `MJInboxThreadListController`.
 * Covers every display field, avatar lookup input, triage badge, linked-record count,
 * busy-chat collapse badge, and visible tag pill.
 */
export function ComputeInboxThreadRowFingerprint(
  thread: InboxThreadModel,
  busyChatCollapseThreshold = DEFAULT_BUSY_CHAT_COLLAPSE_THRESHOLD,
): string {
  const activeLinksCount = CoalesceInboxConnectedRecords(CollectInboxRecordLinks(thread)).length;
  const surface = DecideSurface(thread, busyChatCollapseThreshold);
  const cleanTags = (thread.Tags ?? []).map((t) => t.trim()).filter(Boolean);
  const avatarLookupParticipants = (thread.Participants ?? []).map((pt) => [
    pt.Name ?? '',
    pt.Address ?? '',
    pt.ExternalUserID ?? '',
    Boolean(pt.IsSelf),
  ]);
  return JSON.stringify([
    normalizeIdKey(thread.ID),
    normalizeIdKey(thread.AccountID),
    thread.SenderName,
    thread.SenderAddress,
    thread.SenderExternalUserID ?? '',
    thread.LastMessageDirection ?? '',
    thread.LastMessageSenderName ?? '',
    thread.LastMessageSenderAddress ?? '',
    thread.LastMessageIsCurrentUser ?? '',
    avatarLookupParticipants,
    thread.IsRead,
    thread.UnreadCount ?? 0,
    ResolveThreadAttachmentCount(thread),
    thread.LastActivityAt,
    thread.Subject,
    thread.Snippet,
    thread.ChannelShape,
    thread.ChannelDisplayName,
    thread.ChannelDriverClass,
    thread.SourceChannelKind ?? '',
    thread.Capabilities?.ConversationModel ?? '',
    hashTextPayload(thread.ChannelIconUrl),
    hashTextPayload(thread.ThreadAvatarUrl),
    thread.ContainerName ?? '',
    thread.SubContainerName ?? '',
    thread.ContainerDeepLinkUrl ?? '',
    thread.ProviderThreadID ?? '',
    thread.WebUrl ?? '',
    thread.ExternalOpenMeta ? hashTextPayload(JSON.stringify(thread.ExternalOpenMeta)) : '',
    thread.ItemKind ?? 'thread',
    Boolean(thread.NeedsAction),
    thread.ActionCompletedAt ?? '',
    thread.NotificationIconClass ?? '',
    thread.NotificationColor ?? '',
    thread.NotificationSourceAppName ?? '',
    thread.NotificationPriority ?? '',
    thread.IsExternalAudience,
    thread.TriagePriority ?? '',
    activeLinksCount,
    surface.ShouldCollapse,
    surface.HiddenCount,
    cleanTags,
    (thread.Projects ?? []).map((p) => `${normalizeIdKey(p.ProjectID)}:${p.ProjectName}:${p.ProjectColor ?? ''}`),
    projectMeetingInvite(resolveThreadMeetingInviteForFingerprint(thread)),
  ]);
}

function resolveThreadMeetingInviteForFingerprint(
  thread: InboxThreadModel,
): InboxMeetingInviteModel | null {
  if (thread.MeetingInvite) return thread.MeetingInvite;
  for (let i = (thread.Messages?.length ?? 0) - 1; i >= 0; i--) {
    if (thread.Messages[i]?.MeetingInvite) {
      return thread.Messages[i]!.MeetingInvite ?? null;
    }
  }
  return null;
}

/**
 * Deterministic fingerprint for a single hydrated message rendered by `MJInboxThreadDetailController`.
 * Large body fields (`BodyPlainText`, `BodyHTML`, `QuotedText`) are hashed to keep memory tiny.
 */
export function ComputeInboxMessageFingerprint(message: InboxMessageModel): string {
  return JSON.stringify([
    normalizeIdKey(message.ID),
    normalizeIdKey(message.ThreadID),
    message.ProviderMessageID ?? '',
    message.WebUrl ?? '',
    message.MessageKind,
    message.Direction,
    message.SourceChannelKind ?? '',
    message.SenderName,
    message.SenderAddress,
    message.SenderExternalUserID ?? '',
    projectParticipants(message.Recipients),
    message.Subject,
    hashTextPayload(message.BodyPlainText),
    hashTextPayload(message.BodyHTML),
    hashTextPayload(message.QuotedText),
    message.ReplyTo
      ? [
          message.ReplyTo.MessageID ?? '',
          message.ReplyTo.SenderName ?? '',
          message.ReplyTo.Timestamp ?? '',
          hashTextPayload(message.ReplyTo.PreviewText),
        ]
      : null,
    message.SentOrReceivedAt,
    message.IsExternalAudience,
    message.OutboxState ?? '',
    message.OutboxSendsAt ?? '',
    message.OutboxError ?? '',
    Boolean(message.IsDraft),
    projectAttachments(message.Attachments),
    projectReactions(message.Reactions),
    projectMeetingInvite(message.MeetingInvite),
    projectEntityLinks(message.EntityLinks),
    projectEntityLinks(message.RecordLinks),
    projectEntityLinks(message.EntityReferences),
    message.TrustState ?? '',
    message.SanitizerStatus ?? '',
    hashTextPayload(message.SanitizerSummaryJSON),
    message.AgentHandledAt ?? '',
    message.AgentHandledByRunID ?? '',
    hashTextPayload(message.RuleEvaluationJSON),
  ]);
}

/**
 * Deterministic fingerprint for all thread-level summary, triage, link, and hydration fields
 * (excluding individual message bodies).
 */
export function ComputeInboxThreadSummaryFingerprint(thread: InboxThreadModel): string {
  return JSON.stringify([
    normalizeIdKey(thread.ID),
    normalizeIdKey(thread.AccountID),
    normalizeIdKey(thread.ChannelTypeID),
    thread.ChannelDisplayName,
    thread.ChannelDriverClass,
    thread.ChannelCategory,
    thread.ChannelShape,
    thread.SourceChannelKind ?? '',
    thread.Capabilities?.ConversationModel ?? '',
    hashTextPayload(thread.ChannelIconUrl),
    hashTextPayload(thread.ThreadAvatarUrl),
    thread.ContainerName ?? '',
    thread.SubContainerName ?? '',
    thread.ContainerDeepLinkUrl ?? '',
    thread.ProviderThreadID ?? '',
    thread.WebUrl ?? '',
    thread.ExternalOpenMeta ? hashTextPayload(JSON.stringify(thread.ExternalOpenMeta)) : '',
    thread.ItemKind ?? 'thread',
    Boolean(thread.NeedsAction),
    thread.ActionCompletedAt ?? '',
    thread.NotificationIconClass ?? '',
    thread.NotificationColor ?? '',
    thread.NotificationSourceAppName ?? '',
    thread.NotificationPriority ?? '',
    thread.Subject,
    thread.Snippet,
    thread.SenderName,
    thread.SenderAddress,
    thread.SenderExternalUserID ?? '',
    thread.LastMessageDirection ?? '',
    thread.LastMessageSenderName ?? '',
    thread.LastMessageSenderAddress ?? '',
    thread.LastMessageIsCurrentUser ?? '',
    projectParticipants(thread.Participants),
    thread.LastActivityAt,
    thread.Status,
    thread.IsRead,
    thread.UnreadCount ?? 0,
    thread.IsStarred,
    thread.NeedsReply,
    thread.IsExternalAudience,
    thread.HasSentMessage,
    ResolveThreadAttachmentCount(thread),
    thread.MessageCount,
    thread.MessagesPerHour,
    thread.MentionsCurrentUser,
    thread.SnoozedUntil ?? '',
    thread.AudienceHash ?? '',
    projectParticipants(thread.AudienceRecipients ?? []),
    thread.Tags ?? [],
    (thread.Projects ?? []).map((p) => `${normalizeIdKey(p.ProjectID)}:${p.ProjectName}`),
    thread.TriagePriority ?? '',
    thread.TriageCategoryName ?? '',
    thread.TriageSummary ?? '',
    normalizeIdKey(thread.TriagePromptRunID),
    thread.TriageProvenance ? hashTextPayload(JSON.stringify(thread.TriageProvenance)) : '',
    Boolean(thread.SupportsReactions),
    thread.ReactionCapabilities
      ? [
          thread.ReactionCapabilities.Supported,
          thread.ReactionCapabilities.AllowedEmojis ?? null,
          thread.ReactionCapabilities.SupportsRemove ?? true,
          thread.ReactionCapabilities.MaxPerMessagePerUser ?? null,
        ]
      : null,
    thread.PromotionState ?? 'None',
    Boolean(thread.IsHydrated),
    thread.HydrationError ?? '',
    thread.FrontDoorContext ? hashTextPayload(JSON.stringify(thread.FrontDoorContext)) : '',
    projectMeetingInvite(thread.MeetingInvite),
    projectEntityLinks(thread.EntityLinks),
    projectEntityLinks(thread.RecordLinks),
    projectEntityLinks(thread.EntityReferences),
  ]);
}

/**
 * Deterministic fingerprint for a thread and all of its hydrated messages.
 * Used by `MJInboxThreadDetailController` to skip redundant full re-renders (preserving `<iframe srcdoc>`).
 */
export function ComputeInboxThreadDetailFingerprint(thread: InboxThreadModel | null): string {
  if (!thread) return '__null__';
  const msgFingerprints = (thread.Messages ?? []).map((m) => ComputeInboxMessageFingerprint(m));
  return JSON.stringify([ComputeInboxThreadSummaryFingerprint(thread), msgFingerprints]);
}

/**
 * Deterministic fingerprint for an ordered list of threads plus optional server total count.
 * Used by `MJInboxConnectedWorkspaceComponent` to skip no-op `WorkspaceData` replacements during silent sync.
 */
export function ComputeInboxThreadListFingerprint(
  threads: ReadonlyArray<InboxThreadModel>,
  totalCount?: number,
): string {
  return JSON.stringify([
    typeof totalCount === 'number' ? totalCount : null,
    threads.map((t) => ComputeInboxThreadDetailFingerprint(t)),
  ]);
}
