/**
 * Pure L0 Compose, Reply / Reply All / Forward, External-Audience Guardrail,
 * People/Org recipient autocomplete, and AI Draft gating engine.
 */

import {
  IsChatConversationModel,
  ResolveThreadCapabilities,
  type ResolvedInboxChannelCapabilities,
} from './channel-capabilities.engine.js';
import { NormalizeOutboundInboxHtml } from './message-format.engine.js';
import {
  DEFAULT_MAX_OUTBOUND_ATTACHMENT_BYTES,
  DEFAULT_MAX_OUTBOUND_ATTACHMENT_COUNT,
  FormatAttachmentFileSize,
  DEFAULT_MAX_OUTBOUND_TOTAL_ATTACHMENT_BYTES,
  ValidateClientOutboundAttachment,
} from './outbound-attachments.engine.js';
import type {
  InboxAttachmentModel,
  InboxChannelTypeModel,
  InboxComposeMode,
  InboxComposeSubmission,
  InboxEffectiveGovernanceState,
  InboxMessageModel,
  InboxParticipantModel,
  InboxRecipientCandidate,
  InboxReplySubmission,
  InboxSendDraftSubmission,
  InboxSendResultModel,
  InboxThreadModel,
} from '../types/inbox-models.js';

const EXTERNAL_SEND_CONFIRMATION_ERROR_REGEX =
  /external(?:acknowledged|\s+recipients?\s+detected|\s+sends?\s+require|\s+draft\s+send\s+requires)|expectedaudiencehash|audience\s*hash|audience\s+changed|toctou|confirm\s+the\s+verified\s+(?:external\s+)?audience/i;

/**
 * Returns `true` ONLY when a failed send result is genuinely an external-recipient /
 * AudienceHash confirmation refusal — never on channel permission errors (such as missing
 * `ChatMessage.Send`), governance denials, or provider dispatch failures (`OutboxState === 'Failed'`).
 */
export function IsExternalSendConfirmationError(
  result: Pick<InboxSendResultModel, 'Success' | 'OutboxState' | 'AudienceHash' | 'ErrorMessage'>,
): boolean {
  if (result.Success || !result.AudienceHash) {
    return false;
  }
  if (result.OutboxState === 'Failed') {
    return false;
  }
  const message = (result.ErrorMessage ?? '').trim();
  if (!message) {
    return true;
  }
  return EXTERNAL_SEND_CONFIRMATION_ERROR_REGEX.test(message);
}

/** Maximum autocomplete suggestions returned per recipient input query. */
export const MAX_RECIPIENT_SUGGESTIONS = 8; // keeps recipient popover compact and keyboard-scannable

/** State of an active Compose or Reply draft. */
export interface InboxComposerDraftState {
  Mode: InboxComposeMode;
  AccountID: string;
  ThreadID: string | null;
  To: InboxParticipantModel[];
  CC: InboxParticipantModel[];
  BCC: InboxParticipantModel[];
  Subject: string;
  BodyPlainText: string;
  /** Optional sanitized rich HTML authored in the WYSIWYG composer. */
  BodyHTML?: string | null;
  Attachments: InboxAttachmentModel[];
  ExternalAcknowledged: boolean;
  IsDraftingAI: boolean;
  ServerAudienceHash: string | null;
  /** True when replying inside a chat/conversation channel (Teams, Slack, MJ Collaboration). */
  IsChatReply?: boolean;
  /** True when the server explicitly required external-audience confirmation for this draft even if local recipients didn't flag it. */
  ServerRequiresExternalConfirmation?: boolean;
  /** True when a chat send was refused due to audience drift and requires a verified server preview before retry (R5-H9). */
  ServerRequiresAudienceVerification?: boolean;
  /** Connected account email/handle used to treat same-domain colleagues as internal. */
  AccountAddress?: string | null;
  /** Existing server draft or cancelled message ID when editing an unsent message in place. */
  SourceDraftMessageID?: string | null;
  /** Original account ID of {@link SourceDraftMessageID} (detects cross-account switches in Compose). */
  SourceDraftAccountID?: string | null;
}

/** Computed readiness and external-audience guardrail check for a composer draft. */
export interface InboxComposerValidation {
  CanSend: boolean;
  HasExternalRecipients: boolean;
  ExternalRecipients: InboxParticipantModel[];
  RequiresExternalAck: boolean;
  /** Strictly a server-issued HMAC AudienceHash (or `null` when none has been issued for this exact audience). Never a client-computed hash. */
  EffectiveAudienceHash: string | null;
  /** Local UI fingerprint used solely to detect audience edits between server previews. */
  PreviewFingerprint: string;
  CanRequestAIDraft: boolean;
  AIDraftDisabledReason: string | null;
  BlockingReason: string | null;
}

/** Check whether an email/recipient address is syntactically plausible (mirrors server validation). */
export function IsPlausibleRecipientAddress(address: string): boolean {
  const trimmed = address.trim();
  if (!trimmed || /\s/.test(trimmed)) {
    return false;
  }
  const atIndex = trimmed.indexOf('@');
  if (atIndex <= 0 || atIndex !== trimmed.lastIndexOf('@')) {
    return false;
  }
  const domain = trimmed.slice(atIndex + 1);
  return (
    domain.length >= 3 &&
    domain.includes('.') &&
    !domain.startsWith('.') &&
    !domain.endsWith('.')
  );
}

/** Compute a deterministic, stable L0 preview fingerprint for an audience set. */
export function ComputePreviewAudienceHash(
  recipients: ReadonlyArray<InboxParticipantModel>,
): string {
  const normalized = recipients
    .map((r) => `${(r.Role ?? 'To').toUpperCase()}:${(r.Address ?? '').trim().toLowerCase()}`)
    .sort()
    .join('|');
  // Pure FNV-1a 32-bit digest for deterministic UI TOCTOU preview (server verifies HMAC AudienceHash).
  let hash = 2166136261; // FNV-1a 32-bit offset basis
  for (let i = 0; i < normalized.length; i++) {
    hash ^= normalized.charCodeAt(i);
    hash = Math.imul(hash, 16777619); // FNV-1a 32-bit prime
  }
  return `aud_${(hash >>> 0).toString(16).padStart(8, '0')}`;
}

const UUID_IDENTIFIER_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const CONSUMER_EMAIL_DOMAINS = new Set([
  'gmail.com', 'googlemail.com', 'outlook.com', 'hotmail.com', 'live.com', 'msn.com',
  'yahoo.com', 'icloud.com', 'me.com', 'aol.com', 'proton.me', 'protonmail.com',
]);

/** Return true when `value` is a raw UUID / Entra object GUID (never an email domain or display subtitle). */
export function IsUuidIdentifier(value: string | null | undefined): boolean {
  return typeof value === 'string' && UUID_IDENTIFIER_RE.test(value.trim());
}

const EXPLICIT_CHAT_DRIVER_RE = /(?:teams|slack|sms|whatsapp|telegram|imessage|collab)/i;
const GENERIC_CHAT_LABEL_RE = /(?:teams|slack|sms|\bchat\b|whatsapp|telegram|imessage)/i;

/** Determine whether a thread belongs to a chat/conversation channel (metadata/capability-driven first). */
export function IsChatChannelThread(
  thread:
    | (Pick<InboxThreadModel, 'ChannelShape' | 'ChannelDriverClass' | 'SourceChannelKind'> & {
        ChannelTypeID?: string | null;
        ChannelDisplayName?: string | null;
        Capabilities?: InboxThreadModel['Capabilities'];
      })
    | null
    | undefined,
  channelTypes?: ReadonlyArray<InboxChannelTypeModel>,
  resolvedCaps?: Pick<ResolvedInboxChannelCapabilities, 'ConversationModel'> | null,
): boolean {
  if (!thread) return false;
  if (resolvedCaps) {
    return IsChatConversationModel(resolvedCaps);
  }
  const matchedChannel =
    channelTypes && thread.ChannelTypeID
      ? channelTypes.find(
          (c) => c.ID.trim().toLowerCase() === thread.ChannelTypeID!.trim().toLowerCase(),
        )
      : undefined;
  // When thread or channel metadata declares capabilities (even shape-only Mail/Conversation),
  // resolve strictly from metadata so driver-name regex heuristics never contradict capabilities.
  if (thread.Capabilities || matchedChannel?.Capabilities) {
    return IsChatConversationModel(ResolveThreadCapabilities(thread, channelTypes));
  }
  if (thread.ChannelShape === 'Conversation') return true;
  if (
    thread.SourceChannelKind === 'Teams' ||
    thread.SourceChannelKind === 'Slack' ||
    thread.SourceChannelKind === 'SMS' ||
    thread.SourceChannelKind === 'Chat' ||
    thread.SourceChannelKind === 'Collaboration'
  ) {
    return true;
  }
  if (
    thread.ChannelDriverClass === 'TeamsDelegatedChat' ||
    thread.ChannelDriverClass === 'TeamsDelegatedChannels' ||
    thread.ChannelDriverClass === 'GoogleChat' ||
    thread.ChannelDriverClass === 'MJCollaboration' ||
    EXPLICIT_CHAT_DRIVER_RE.test(thread.ChannelDriverClass ?? '')
  ) {
    return true;
  }
  if (thread.ChannelShape !== 'Mail' && thread.ChannelShape !== 'Ticket') {
    if (GENERIC_CHAT_LABEL_RE.test(thread.ChannelDisplayName ?? '')) {
      return true;
    }
  }
  return false;
}

/** Combine org `internalDomains` with a connected work account's own non-consumer email domain. */
export function BuildEffectiveInternalDomains(
  internalDomains: ReadonlyArray<string>,
  accountAddress?: string | null,
): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const d of internalDomains) {
    const cleaned = d.trim().toLowerCase().replace(/^@/, '');
    if (cleaned && !seen.has(cleaned)) {
      seen.add(cleaned);
      out.push(cleaned);
    }
  }
  const acct = (accountAddress ?? '').trim().toLowerCase();
  const at = acct.lastIndexOf('@');
  if (at > 0) {
    const domain = acct.slice(at + 1).trim();
    if (domain && !CONSUMER_EMAIL_DOMAINS.has(domain) && !seen.has(domain)) {
      seen.add(domain);
      out.push(domain);
    }
  }
  return out;
}

/** Determine whether an email address is external relative to configured internal domains and account domain. */
export function IsAddressExternal(
  address: string,
  internalDomains: ReadonlyArray<string>,
  accountAddress?: string | null,
): boolean {
  const trimmed = address.trim().toLowerCase();
  if (!trimmed || IsUuidIdentifier(trimmed)) {
    return false;
  }
  const atIndex = trimmed.lastIndexOf('@');
  if (atIndex === -1) {
    return false;
  }
  const domain = trimmed.slice(atIndex + 1);
  const effective = BuildEffectiveInternalDomains(internalDomains, accountAddress);
  if (effective.length === 0) {
    return true;
  }
  return !effective.some((d) => d === domain);
}

/** Parse a comma/semicolon-separated address string into normalized recipients. */
export function ParseRecipientInput(
  raw: string,
  role: 'To' | 'CC' | 'BCC',
  internalDomains: ReadonlyArray<string>,
  accountAddress?: string | null,
): InboxParticipantModel[] {
  const parts = raw
    .split(/[;,]+/)
    .map((segment) => segment.trim())
    .filter((segment) => segment.length > 0);

  const seen = new Set<string>();
  const result: InboxParticipantModel[] = [];
  for (const part of parts) {
    const angleMatch = /^(.*?)\s*<([^>]+)>$/.exec(part);
    const name = angleMatch?.[1]?.trim() || part;
    const address = (angleMatch?.[2] ?? part).trim().toLowerCase();
    if (!address || seen.has(address)) {
      continue;
    }
    seen.add(address);
    result.push({
      Name: name,
      Address: address,
      Role: role,
      IsExternal: IsAddressExternal(address, internalDomains, accountAddress),
    });
  }
  return result;
}

/** Filter People / Organization autocomplete candidates by query text. */
export function FilterRecipientCandidates(
  candidates: ReadonlyArray<InboxRecipientCandidate>,
  query: string,
  excludeAddresses: ReadonlyArray<string> = [],
): InboxRecipientCandidate[] {
  return RankAndMergeRecipientCandidates(candidates, [], query, excludeAddresses, MAX_RECIPIENT_SUGGESTIONS);
}

/** Weight bonus added when a candidate is a frequent recent correspondent. */
const RECENT_CANDIDATE_SOURCE_BONUS = 50; // prioritizes people the user actively emails on this account
/** Weight multiplier per historical interaction (capped to avoid overshadowing exact prefix matches). */
const RECENT_FREQUENCY_SCORE_STEP = 5; // smooth boost per prior exchange
/** Maximum frequency boost points applied to a recent correspondent. */
const MAX_RECENT_FREQUENCY_BONUS = 60; // prevents very old high-volume lists from outranking exact prefix hits
/** Recency window in milliseconds (30 days) for recency decay bonus. */
const RECENCY_WINDOW_MS = 30 * 24 * 60 * 60 * 1000; // 30-day recency boost horizon
/** Maximum recency bonus points for correspondents seen within the last 30 days. */
const MAX_RECENCY_BONUS = 30; // rewards recently emailed colleagues
/** Score bonus when candidate name or email starts directly with the user's typed prefix. */
const EXACT_PREFIX_MATCH_BONUS = 80; // ensures direct prefix matches surface at the top of the listbox

/**
 * Merge, deduplicate (by normalized lowercase email/handle), filter, and rank local + remote
 * recipient candidates so recent frequent correspondents and exact prefix matches surface first.
 */
export function RankAndMergeRecipientCandidates(
  localCandidates: ReadonlyArray<InboxRecipientCandidate>,
  remoteCandidates: ReadonlyArray<InboxRecipientCandidate>,
  query: string,
  excludeAddresses: ReadonlyArray<string> = [],
  maxResults: number = MAX_RECIPIENT_SUGGESTIONS,
  nowMs: number = Date.now(),
): InboxRecipientCandidate[] {
  const excluded = new Set(excludeAddresses.map((a) => a.trim().toLowerCase()).filter(Boolean));
  const merged = new Map<string, InboxRecipientCandidate>();

  const absorb = (item: InboxRecipientCandidate): void => {
    const addrKey = item.Address.trim().toLowerCase();
    if (!addrKey || excluded.has(addrKey)) {
      return;
    }
    const existing = merged.get(addrKey);
    if (!existing) {
      merged.set(addrKey, { ...item });
      return;
    }
    const existingNameIsEmail =
      existing.Name.trim().toLowerCase() === addrKey || existing.Name.trim().length === 0;
    const nextNameIsBetter =
      existingNameIsEmail && item.Name.trim().length > 0 && item.Name.trim().toLowerCase() !== addrKey;
    const resolvedSource =
      existing.Source === 'Recent' || item.Source === 'Recent'
        ? 'Recent'
        : (existing.Source ?? item.Source);
    const resolvedFreq = Math.max(existing.Frequency ?? 0, item.Frequency ?? 0);
    const resolvedLast = pickNewerIso(existing.LastInteractionAt, item.LastInteractionAt);
    merged.set(addrKey, {
      ...existing,
      Name: nextNameIsBetter ? item.Name : existing.Name,
      Organization: existing.Organization || item.Organization || null,
      EntityName: existing.EntityName || item.EntityName || null,
      AvatarUrl: existing.AvatarUrl || item.AvatarUrl || null,
      IsExternal: existing.IsExternal && item.IsExternal,
      ...(resolvedSource ? { Source: resolvedSource } : {}),
      ...(resolvedFreq > 0 ? { Frequency: resolvedFreq } : {}),
      ...(resolvedLast ? { LastInteractionAt: resolvedLast } : {}),
    });
  };

  for (const c of remoteCandidates) absorb(c);
  for (const c of localCandidates) absorb(c);

  const needle = query.trim().toLowerCase();
  const scored: Array<{ Candidate: InboxRecipientCandidate; Score: number }> = [];
  for (const c of merged.values()) {
    const nameLower = c.Name.trim().toLowerCase();
    const addrLower = c.Address.trim().toLowerCase();
    const orgLower = (c.Organization ?? '').trim().toLowerCase();
    if (
      needle &&
      !nameLower.includes(needle) &&
      !addrLower.includes(needle) &&
      !orgLower.includes(needle)
    ) {
      continue;
    }
    let score = 0;
    if (needle) {
      if (addrLower.startsWith(needle) || nameLower.startsWith(needle)) {
        score += EXACT_PREFIX_MATCH_BONUS;
      } else if (nameLower.split(/\s+/).some((part) => part.startsWith(needle))) {
        score += EXACT_PREFIX_MATCH_BONUS / 2;
      }
    }
    if (c.Source === 'Recent') {
      score += RECENT_CANDIDATE_SOURCE_BONUS;
    }
    if (typeof c.Frequency === 'number' && c.Frequency > 0) {
      score += Math.min(MAX_RECENT_FREQUENCY_BONUS, c.Frequency * RECENT_FREQUENCY_SCORE_STEP);
    }
    if (c.LastInteractionAt) {
      const ts = Date.parse(c.LastInteractionAt);
      if (Number.isFinite(ts) && ts <= nowMs) {
        const ageMs = Math.max(0, nowMs - ts);
        if (ageMs < RECENCY_WINDOW_MS) {
          score += Math.round(MAX_RECENCY_BONUS * (1 - ageMs / RECENCY_WINDOW_MS));
        }
      }
    }
    scored.push({ Candidate: c, Score: score });
  }

  scored.sort((a, b) => {
    if (b.Score !== a.Score) return b.Score - a.Score;
    return a.Candidate.Name.localeCompare(b.Candidate.Name);
  });

  return scored.slice(0, Math.max(1, maxResults)).map((s) => s.Candidate);
}

/** Extract clean 1-2 character avatar initials from a recipient display name or email address. */
export function ExtractRecipientInitials(name: string | null | undefined, address?: string | null): string {
  const cleaned = (name ?? '').trim();
  const base = cleaned && !cleaned.includes('@') ? cleaned : (address ?? cleaned).split('@')[0] ?? '';
  const parts = base
    .replace(/[^a-zA-Z0-9\s._-]/g, ' ')
    .split(/[\s._-]+/)
    .filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0]![0] ?? ''}${parts[parts.length - 1]![0] ?? ''}`.toUpperCase();
  }
  if (parts.length === 1 && parts[0]!.length > 0) {
    return parts[0]!.slice(0, 2).toUpperCase();
  }
  return '?';
}

function pickNewerIso(a?: string | null, b?: string | null): string | null {
  const aMs = a ? Date.parse(a) : Number.NaN;
  const bMs = b ? Date.parse(b) : Number.NaN;
  if (Number.isFinite(aMs) && Number.isFinite(bMs)) {
    return bMs > aMs ? b! : a!;
  }
  if (Number.isFinite(aMs)) return a!;
  if (Number.isFinite(bMs)) return b!;
  return null;
}

/**
 * Shared predicate identifying messages eligible to anchor default Reply / Reply All audiences
 * and participant derivation (matches server `BuildCanonicalReplyAudience` — excludes Draft,
 * Queued, Pending Approval, Sending, Failed, and Cancelled messages).
 */
export function IsEligibleReplyAnchorMessage(message: InboxMessageModel): boolean {
  return (
    message.MessageKind !== 'Draft' &&
    !message.IsDraft &&
    (!message.OutboxState || message.OutboxState === 'None' || message.OutboxState === 'Sent')
  );
}

/**
 * Canonical L0 recipient classification normalizer shared across restored drafts, audience preview
 * requests, refusal refreshes, validation, and outbound submissions.
 *
 * Ensures legacy persisted same-domain email recipients (previously saved with `IsExternal: true`
 * when `InternalDomains` was empty) normalize consistently across preview and send so they never
 * enter an `AudienceHash` retry loop, while preserving server-side fail-closed classification and
 * UUID/synthetic chat guest external flags.
 */
export function NormalizeRecipientClassification(
  recipients: ReadonlyArray<InboxParticipantModel>,
  internalDomains: ReadonlyArray<string>,
  accountAddress?: string | null,
  isChatReply: boolean = false,
): InboxParticipantModel[] {
  const effectiveInternal = BuildEffectiveInternalDomains(internalDomains, accountAddress);
  return recipients.map((r) => {
    const addr = (r.Address ?? '').trim();
    const safeName = (r.Name ?? '').trim() || addr;
    if (isChatReply) {
      if (
        !addr ||
        IsUuidIdentifier(addr) ||
        !addr.includes('@') ||
        addr.toLowerCase().startsWith('teams-chat:')
      ) {
        return { ...r, Name: safeName, Address: addr, IsExternal: Boolean(r.IsExternal) };
      }
      if (effectiveInternal.length > 0) {
        // Never downgrade a server-flagged external conversation guest (e.g. M365 B2B #EXT# guest).
        return {
          ...r,
          Name: safeName,
          Address: addr,
          IsExternal: Boolean(r.IsExternal) || IsAddressExternal(addr, internalDomains, accountAddress),
        };
      }
      return { ...r, Name: safeName, Address: addr, IsExternal: Boolean(r.IsExternal) };
    }
    if (IsUuidIdentifier(addr)) {
      return { ...r, Name: safeName, Address: addr, IsExternal: false };
    }
    if (
      addr.includes('@') &&
      effectiveInternal.length > 0 &&
      !IsAddressExternal(addr, internalDomains, accountAddress)
    ) {
      return { ...r, Name: safeName, Address: addr, IsExternal: false };
    }
    return { ...r, Name: safeName, Address: addr, IsExternal: Boolean(r.IsExternal) };
  });
}

function buildNormalizedRecipientKey(participant: InboxParticipantModel): string {
  const role = (participant.Role ?? 'To').toUpperCase();
  const identity = (
    (participant.Address ?? '').trim() ||
    (participant.ExternalUserID ?? '').trim() ||
    (participant.Name ?? '').trim()
  ).toLowerCase();
  return `${role}:${identity}`;
}

/** Build initial Reply / Reply All / Forward draft state from a thread. */
export function CreateThreadReplyDraft(
  thread: InboxThreadModel,
  mode: 'reply' | 'replyAll' | 'forward',
  currentUserAddress?: string | null,
  accountAddress?: string | null,
  channelTypes?: ReadonlyArray<InboxChannelTypeModel>,
  resolvedCaps?: Pick<ResolvedInboxChannelCapabilities, 'ConversationModel'> | null,
): InboxComposerDraftState {
  if (IsChatChannelThread(thread, channelTypes, resolvedCaps)) {
    const hasAuthoritativeAudience =
      Array.isArray(thread.AudienceRecipients) && thread.AudienceRecipients.length > 0;
    if (hasAuthoritativeAudience) {
      // Server returned the exact caller-visible recipient roster bound to thread.AudienceHash;
      // render EVERY verified participant without dropping login-matching or UUID-only entries (R4-H11).
      const authoritativeParticipants = thread.AudienceRecipients!.map((p): InboxParticipantModel => {
        const rawAddr = (p.Address ?? '').trim();
        const isUuidAddr = IsUuidIdentifier(rawAddr);
        const cleanName = (p.Name ?? '').trim();
        return {
          ...p,
          Name: cleanName || (!isUuidAddr && rawAddr ? rawAddr : 'Teams Participant'),
          ExternalUserID: p.ExternalUserID ?? (isUuidAddr ? rawAddr : null),
          Address: isUuidAddr ? '' : rawAddr,
          Role: p.Role ?? 'To',
          IsExternal: Boolean(p.IsExternal),
        };
      });
      return {
        Mode: 'reply',
        AccountID: thread.AccountID,
        ThreadID: thread.ID,
        To: authoritativeParticipants,
        CC: [],
        BCC: [],
        Subject: thread.Subject,
        BodyPlainText: '',
        Attachments: [],
        ExternalAcknowledged: false,
        IsDraftingAI: false,
        ServerAudienceHash: thread.AudienceHash ?? null,
        IsChatReply: true,
        AccountAddress: accountAddress ?? currentUserAddress ?? null,
      };
    }

    const accountSelfKey = (accountAddress ?? '').trim().toLowerCase();
    const loginSelfKey = (currentUserAddress ?? '').trim().toLowerCase();
    const selfKeys = new Set([accountSelfKey, loginSelfKey].filter(Boolean));
    let droppedVerifiedCandidate = false;
    const chatParticipants: InboxParticipantModel[] = [];
    for (const p of thread.Participants ?? []) {
      if (p.IsSelf) continue;
      const rawAddr = (p.Address ?? '').trim();
      const addrLower = rawAddr.toLowerCase();
      if (addrLower && selfKeys.has(addrLower)) {
        // If login email differs from sending account address and matched a thread participant,
        // filtering it diverges from the server's account-based audience -> invalidate cached hash (R4-H11).
        if (accountSelfKey && addrLower !== accountSelfKey) {
          droppedVerifiedCandidate = true;
        }
        continue;
      }
      const isUuidAddr = IsUuidIdentifier(rawAddr);
      const cleanName = (p.Name ?? '').trim();
      if (isUuidAddr && !cleanName) {
        droppedVerifiedCandidate = true;
        continue;
      }
      if (!((rawAddr && !isUuidAddr) || cleanName)) continue;
      chatParticipants.push({
        ...p,
        Name: cleanName || rawAddr,
        ExternalUserID: p.ExternalUserID ?? (isUuidAddr ? rawAddr : null),
        Address: isUuidAddr ? '' : rawAddr,
        IsExternal: Boolean(p.IsExternal),
      });
    }
    return {
      Mode: 'reply',
      AccountID: thread.AccountID,
      ThreadID: thread.ID,
      To: chatParticipants,
      CC: [],
      BCC: [],
      Subject: thread.Subject,
      BodyPlainText: '',
      Attachments: [],
      ExternalAcknowledged: false,
      IsDraftingAI: false,
      ServerAudienceHash: droppedVerifiedCandidate ? null : (thread.AudienceHash ?? null),
      IsChatReply: true,
      AccountAddress: accountAddress ?? currentUserAddress ?? null,
    };
  }
  const selfAddresses = new Set<string>();
  for (const addr of [currentUserAddress, accountAddress]) {
    const norm = (addr ?? '').trim().toLowerCase();
    if (norm) {
      selfAddresses.add(norm);
    }
  }
  let toList: InboxParticipantModel[] = [];
  let ccList: InboxParticipantModel[] = [];

  const effectiveAccountDomains = BuildEffectiveInternalDomains([], accountAddress);
  const nonDraftMessages = thread.Messages.filter(IsEligibleReplyAnchorMessage);
  const latestInbound = [...nonDraftMessages].reverse().find((m) => m.Direction === 'Inbound');
  const latestAny = nonDraftMessages[nonDraftMessages.length - 1];
  const anchorMsg = latestInbound ?? latestAny;
  const hasOnlyUnsentMessages = thread.Messages.length > 0 && nonDraftMessages.length === 0;
  const isOutboundOnly = Boolean(anchorMsg && anchorMsg.Direction === 'Outbound');
  const anchorSenderAddress = (anchorMsg?.SenderAddress ?? '').trim();
  if (isOutboundOnly && anchorSenderAddress) {
    selfAddresses.add(anchorSenderAddress.toLowerCase());
  }

  if ((mode === 'reply' || mode === 'replyAll') && !hasOnlyUnsentMessages) {
    const unique = new Map<string, InboxParticipantModel>();
    const add = (p: InboxParticipantModel, role: 'To' | 'CC') => {
      if (p.IsSelf) return;
      const addr = (p.Address ?? '').trim();
      const key = addr.toLowerCase();
      if (!addr || selfAddresses.has(key) || unique.has(key)) return;
      const resolvedExternal =
        effectiveAccountDomains.length > 0 && addr.includes('@') && !IsAddressExternal(addr, [], accountAddress)
          ? false
          : Boolean(p.IsExternal);
      unique.set(key, {
        Name: (p.Name ?? '').trim() || addr,
        Address: addr,
        Role: role,
        IsExternal: resolvedExternal,
      });
    };

    if (anchorMsg && anchorMsg.Direction === 'Inbound' && anchorSenderAddress) {
      add(
        {
          Name: anchorMsg.SenderName ?? '',
          Address: anchorSenderAddress,
          Role: 'To',
          IsExternal: anchorMsg.IsExternalAudience || thread.IsExternalAudience,
        },
        'To',
      );
    } else if (!anchorMsg && thread.Messages.length === 0 && (thread.SenderAddress ?? '').trim()) {
      add(
        {
          Name: thread.SenderName ?? '',
          Address: thread.SenderAddress,
          Role: 'To',
          IsExternal: thread.IsExternalAudience,
        },
        'To',
      );
    }

    if (mode === 'replyAll' || unique.size === 0) {
      if (anchorMsg) {
        // Derive Reply / Reply All strictly from the eligible anchor message so a participant who
        // was BCC on the anchor (even if visible in an earlier message) is NEVER promoted to CC (R4-H13).
        for (const rec of anchorMsg.Recipients ?? []) {
          if (rec.Role === 'BCC') continue;
          const nextRole: 'To' | 'CC' = isOutboundOnly
            ? rec.Role === 'CC'
              ? 'CC'
              : 'To'
            : rec.Role === 'CC'
              ? 'CC'
              : unique.size === 0
                ? 'To'
                : 'CC';
          add(rec, nextRole);
        }
      } else if (thread.Messages.length === 0) {
        for (const participant of thread.Participants ?? []) {
          if (participant.Role === 'BCC') continue;
          const nextRole: 'To' | 'CC' =
            participant.Role === 'CC' ? 'CC' : unique.size === 0 ? 'To' : 'CC';
          add(participant, nextRole);
        }
      }
    }

    for (const participant of unique.values()) {
      if (participant.Role === 'CC' && (mode === 'replyAll' || isOutboundOnly)) {
        ccList.push(participant);
      } else {
        toList.push({ ...participant, Role: 'To' });
      }
    }

    // Self-sent email fallback (Apple Mail / Gmail / Outlook behavior):
    // When stripping self addresses leaves 0 recipients on Reply / Reply All, fall back to
    // keeping the original sender / self address so the user can reply cleanly.
    if (toList.length === 0 && ccList.length === 0) {
      const fallbackAddress =
        (anchorMsg?.SenderAddress ?? '').trim() ||
        (thread.SenderAddress ?? '').trim() ||
        accountAddress?.trim() ||
        currentUserAddress?.trim() ||
        '';
      if (fallbackAddress) {
        const fallbackName =
          ((anchorMsg?.SenderAddress ?? '').trim() ? (anchorMsg?.SenderName ?? '').trim() : '') ||
          ((thread.SenderAddress ?? '').trim() ? (thread.SenderName ?? '').trim() : '') ||
          fallbackAddress;
        const matchedStored = (anchorMsg?.Recipients ?? thread.Participants).find(
          (p) => (p.Address ?? '').trim().toLowerCase() === fallbackAddress.toLowerCase(),
        );
        toList = [
          {
            Name: fallbackName,
            Address: fallbackAddress,
            Role: 'To',
            IsExternal: matchedStored ? Boolean(matchedStored.IsExternal) : false,
          },
        ];
      }
    }
  }

  const baseSubject = thread.Subject.replace(/^(re|fwd|fw):\s*/i, '').trim();
  const subjectPrefix = mode === 'forward' ? 'Fwd: ' : 'Re: ';
  const latestMessage = anchorMsg;
  const initialBody =
    mode === 'forward' && latestMessage
      ? `\n\n---------- Forwarded message ----------\nFrom: ${latestMessage.SenderName} <${latestMessage.SenderAddress}>\nSubject: ${thread.Subject}\n\n${latestMessage.BodyPlainText}`
      : '';

  return {
    Mode: mode,
    AccountID: thread.AccountID,
    ThreadID: thread.ID,
    To: toList,
    CC: ccList,
    BCC: [],
    Subject: `${subjectPrefix}${baseSubject}`,
    BodyPlainText: initialBody,
    Attachments: [],
    ExternalAcknowledged: false,
    IsDraftingAI: false,
    // `Inbox.GetThread` computes `AudienceHash` strictly for the canonical `'Reply'` audience.
    // Never reuse it for `replyAll` or `forward` — those obtain their own server HMAC hash.
    ServerAudienceHash: mode === 'reply' ? (thread.AudienceHash ?? null) : null,
    IsChatReply: false,
    AccountAddress: accountAddress ?? currentUserAddress ?? null,
  };
}

/** Build a blank brand-new Compose draft. */
export function CreateNewComposeDraft(
  defaultAccountID: string,
  accountAddress?: string | null,
): InboxComposerDraftState {
  return {
    Mode: 'compose',
    AccountID: defaultAccountID,
    ThreadID: null,
    To: [],
    CC: [],
    BCC: [],
    Subject: '',
    BodyPlainText: '',
    Attachments: [],
    ExternalAcknowledged: false,
    IsDraftingAI: false,
    ServerAudienceHash: null,
    AccountAddress: accountAddress ?? null,
  };
}

function idsMatchCaseInsensitive(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return false;
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

/** Check whether an attachment has sendable content (inline base64 or retained on the same draft row & account). */
export function HasBackedAttachmentContent(
  attachment: InboxAttachmentModel,
  draft: InboxComposerDraftState,
): boolean {
  if (attachment.ContentBase64 && attachment.ContentBase64.trim().length > 0) {
    return true;
  }
  if (
    attachment.StoredOnDraftMessageID &&
    draft.SourceDraftMessageID &&
    idsMatchCaseInsensitive(attachment.StoredOnDraftMessageID, draft.SourceDraftMessageID)
  ) {
    if (
      draft.Mode === 'compose' &&
      draft.SourceDraftAccountID &&
      draft.AccountID &&
      !idsMatchCaseInsensitive(draft.AccountID, draft.SourceDraftAccountID)
    ) {
      return false;
    }
    return true;
  }
  return false;
}

/** Return any attachments in a draft that lack sendable content under the current draft context. */
export function FindUnbackedAttachments(draft: InboxComposerDraftState): InboxAttachmentModel[] {
  return draft.Attachments.filter((att) => !HasBackedAttachmentContent(att, draft));
}

/** Optional user-preference and provider-capability flags evaluated alongside governance in {@link ValidateComposerDraft}. */
export interface InboxComposerValidationOptions {
  /** Whether the user enabled external-recipient confirmation in Inbox Settings (default false). */
  RequireExternalConfirmation?: boolean;
  /** When true, the host can perform a live pre-send audience preview to satisfy `ServerRequiresAudienceVerification` (R5-H9). */
  CanRefreshAudiencePreview?: boolean;
  /** Resolved provider capabilities for the active account/thread (enforces metadata-driven subject & outbound attachment rules). */
  Capabilities?: Partial<
    Pick<
      ResolvedInboxChannelCapabilities,
      | 'ConversationModel'
      | 'SupportsSubjectEditing'
      | 'SupportsOutboundAttachments'
      | 'MaxAttachmentSizeBytes'
      | 'MaxAttachmentCount'
      | 'SupportsNewConversation'
    >
  > | null;
}

function validateStagedAttachmentsAgainstCapabilities(
  attachments: ReadonlyArray<InboxAttachmentModel>,
  caps: InboxComposerValidationOptions['Capabilities'],
): string | null {
  if (attachments.length === 0) {
    return null;
  }
  const supportsOutbound = caps?.SupportsOutboundAttachments ?? true;
  if (!supportsOutbound) {
    return 'The selected account does not support outbound file attachments. Remove attached files or switch to an attachment-capable account.';
  }
  const maxCount =
    typeof caps?.MaxAttachmentCount === 'number' &&
    Number.isFinite(caps.MaxAttachmentCount) &&
    caps.MaxAttachmentCount > 0
      ? Math.floor(caps.MaxAttachmentCount)
      : DEFAULT_MAX_OUTBOUND_ATTACHMENT_COUNT;
  if (attachments.length > maxCount) {
    return `Too many attachments (${attachments.length}). This account allows up to ${maxCount} attachment${maxCount === 1 ? '' : 's'} per message — remove ${attachments.length - maxCount} file${attachments.length - maxCount === 1 ? '' : 's'} before sending.`;
  }
  const maxFileBytes =
    typeof caps?.MaxAttachmentSizeBytes === 'number' &&
    Number.isFinite(caps.MaxAttachmentSizeBytes) &&
    caps.MaxAttachmentSizeBytes > 0
      ? Math.floor(caps.MaxAttachmentSizeBytes)
      : DEFAULT_MAX_OUTBOUND_ATTACHMENT_BYTES;
  let runningBytes = 0;
  for (let i = 0; i < attachments.length; i++) {
    const att = attachments[i]!;
    const check = ValidateClientOutboundAttachment(
      {
        FileName: att.FileName,
        ContentType: att.ContentType,
        SizeBytes: att.SizeBytes,
      },
      attachments.slice(0, i),
      {
        MaxAttachmentSizeBytes: maxFileBytes,
        MaxAttachmentCount: maxCount,
        MaxTotalAttachmentBytes: DEFAULT_MAX_OUTBOUND_TOTAL_ATTACHMENT_BYTES,
      },
    );
    if (check.Valid === false) {
      return check.ErrorMessage;
    }
    runningBytes += att.SizeBytes;
    if (runningBytes > DEFAULT_MAX_OUTBOUND_TOTAL_ATTACHMENT_BYTES) {
      return `Total attachment size exceeds the ${FormatAttachmentFileSize(DEFAULT_MAX_OUTBOUND_TOTAL_ATTACHMENT_BYTES)} limit.`;
    }
  }
  return null;
}

/** Evaluate send readiness, external-audience guardrail, and AI drafting eligibility. */
export function ValidateComposerDraft(
  draft: InboxComposerDraftState,
  governance: InboxEffectiveGovernanceState,
  options?: InboxComposerValidationOptions,
): InboxComposerValidation {
  const isChatReply = Boolean(draft.IsChatReply);
  const internalDomains = governance.EffectivePolicy.InternalDomains ?? [];
  const allRecipients = NormalizeRecipientClassification(
    [...draft.To, ...draft.CC, ...draft.BCC],
    internalDomains,
    draft.AccountAddress,
    isChatReply,
  );
  const invalidRecipient = isChatReply
    ? undefined
    : allRecipients.find((r) => !IsPlausibleRecipientAddress(r.Address));
  const externalRecipients = allRecipients.filter((r) => r.IsExternal);
  const hasExternal = externalRecipients.length > 0 || Boolean(draft.ServerRequiresExternalConfirmation);
  const requireExternalConfirm =
    Boolean(governance.EffectivePolicy.RequireExternalSendConfirm) ||
    Boolean(options?.RequireExternalConfirmation) ||
    Boolean(draft.ServerRequiresExternalConfirmation);
  const requiresExternalAck = hasExternal && requireExternalConfirm;
  const effectiveAudienceHash =
    draft.ServerAudienceHash && draft.ServerAudienceHash.trim().length > 0
      ? draft.ServerAudienceHash.trim()
      : null;
  const previewFingerprint = ComputePreviewAudienceHash(allRecipients);

  const canRequestAIDraft = governance.EffectivePolicy.AllowAgentDrafting;
  const aiDraftDisabledReason = canRequestAIDraft
    ? null
    : `AI drafting disabled by ${governance.LockedByTier.AllowAgentDrafting ?? 'Governance'} policy.`;

  const unbackedAttachment = FindUnbackedAttachments(draft)[0] ?? null;

  const supportsSubject = options?.Capabilities?.SupportsSubjectEditing ?? true;
  const supportsNewConversation = options?.Capabilities?.SupportsNewConversation ?? true;
  const attachmentLimitError = validateStagedAttachmentsAgainstCapabilities(
    draft.Attachments,
    options?.Capabilities,
  );

  let blockingReason: string | null = null;
  if (!draft.AccountID.trim()) {
    blockingReason = 'Select a connected account before sending.';
  } else if (draft.Mode === 'compose' && !supportsNewConversation) {
    blockingReason =
      'The selected account only supports replying inside existing conversations. Choose another account to start a new message.';
  } else if (attachmentLimitError) {
    blockingReason = attachmentLimitError;
  } else if (!isChatReply && allRecipients.length === 0) {
    blockingReason = 'Add at least one recipient before sending.';
  } else if (invalidRecipient) {
    blockingReason = invalidRecipient.Address.trim()
      ? `Invalid recipient address "${invalidRecipient.Address.trim()}".`
      : 'Recipient is missing a valid address.';
  } else if (draft.Mode === 'compose' && supportsSubject && !draft.Subject.trim()) {
    blockingReason = 'Enter a subject before sending.';
  } else if (!draft.BodyPlainText.trim()) {
    blockingReason = 'Write a message before sending.';
  } else if (unbackedAttachment) {
    const isCrossAccountStored =
      draft.Mode === 'compose' &&
      Boolean(
        unbackedAttachment.StoredOnDraftMessageID &&
          draft.SourceDraftMessageID &&
          idsMatchCaseInsensitive(unbackedAttachment.StoredOnDraftMessageID, draft.SourceDraftMessageID) &&
          draft.SourceDraftAccountID &&
          !idsMatchCaseInsensitive(draft.AccountID, draft.SourceDraftAccountID),
      );
    blockingReason = isCrossAccountStored
      ? `Attachment "${unbackedAttachment.FileName}" is stored on the original account's draft. Remove and re-attach it to send from a different account, or switch back to the original account.`
      : `Attachment "${unbackedAttachment.FileName}" has no file content loaded — remove and re-attach it before sending.`;
  } else if (
    isChatReply &&
    draft.ServerRequiresAudienceVerification &&
    !effectiveAudienceHash &&
    !options?.CanRefreshAudiencePreview
  ) {
    blockingReason = 'Audience changed — refresh chat recipients before sending.';
  } else if (requiresExternalAck && !draft.ExternalAcknowledged) {
    blockingReason = 'Acknowledge external recipients before sending.';
  }

  return {
    CanSend: blockingReason === null,
    HasExternalRecipients: hasExternal,
    ExternalRecipients: externalRecipients,
    RequiresExternalAck: requiresExternalAck,
    EffectiveAudienceHash: effectiveAudienceHash,
    PreviewFingerprint: previewFingerprint,
    CanRequestAIDraft: canRequestAIDraft,
    AIDraftDisabledReason: aiDraftDisabledReason,
    BlockingReason: blockingReason,
  };
}

function normalizeSubmittedRecipients(
  list: ReadonlyArray<InboxParticipantModel>,
  validation: InboxComposerValidation,
): InboxParticipantModel[] {
  const externalKeys = new Set(validation.ExternalRecipients.map(buildNormalizedRecipientKey));
  return list.map((r) => ({
    ...r,
    IsExternal: externalKeys.has(buildNormalizedRecipientKey(r)),
  }));
}

function normalizeSubmittedBodyHtml(bodyHtml: string | null | undefined): string | undefined {
  if (!bodyHtml || !bodyHtml.trim()) {
    return undefined;
  }
  const normalized = NormalizeOutboundInboxHtml(bodyHtml);
  return normalized.trim() ? normalized : undefined;
}

/** Convert a validated new-message draft into a submission payload. */
export function BuildComposeSubmission(
  draft: InboxComposerDraftState,
  validation: InboxComposerValidation,
): InboxComposeSubmission {
  const normalizedBodyHtml = normalizeSubmittedBodyHtml(draft.BodyHTML);
  return {
    AccountID: draft.AccountID,
    To: normalizeSubmittedRecipients(draft.To, validation),
    CC: normalizeSubmittedRecipients(draft.CC, validation),
    BCC: normalizeSubmittedRecipients(draft.BCC, validation),
    Subject: draft.Subject.trim(),
    BodyPlainText: draft.BodyPlainText.trim(),
    ...(normalizedBodyHtml ? { BodyHTML: normalizedBodyHtml } : {}),
    Attachments: [...draft.Attachments],
    ...(validation.EffectiveAudienceHash ? { ExpectedAudienceHash: validation.EffectiveAudienceHash } : {}),
    ExternalAcknowledged: Boolean(draft.ExternalAcknowledged),
  };
}

/** Convert a validated thread reply/forward draft into a submission payload. */
export function BuildReplySubmission(
  draft: InboxComposerDraftState,
  validation: InboxComposerValidation,
): InboxReplySubmission {
  const messageKind =
    draft.Mode === 'replyAll' ? 'Reply All' : draft.Mode === 'forward' ? 'Forward' : 'Reply';
  // Conversation-shaped replies (Teams, Slack, MJ Collaboration) have no recipient editor;
  // omit client-cached recipient arrays so the server resolves the live conversation audience
  // authoritatively while `ExpectedAudienceHash` enforces strict TOCTOU protection.
  const recipients =
    draft.IsChatReply && draft.Mode !== 'forward'
      ? []
      : normalizeSubmittedRecipients([...draft.To, ...draft.CC, ...draft.BCC], validation);
  const normalizedBodyHtml = normalizeSubmittedBodyHtml(draft.BodyHTML);
  return {
    ThreadID: draft.ThreadID ?? '',
    MessageKind: messageKind,
    Recipients: recipients,
    Subject: draft.Subject.trim(),
    BodyPlainText: draft.BodyPlainText.trim(),
    ...(normalizedBodyHtml ? { BodyHTML: normalizedBodyHtml } : {}),
    ...(draft.Attachments.length > 0 ? { Attachments: [...draft.Attachments] } : {}),
    ...(validation.EffectiveAudienceHash ? { ExpectedAudienceHash: validation.EffectiveAudienceHash } : {}),
    ExternalAcknowledged: Boolean(draft.ExternalAcknowledged),
  };
}

/** Convert a validated edited draft / cancelled message into an `Inbox.SendDraft` submission payload. */
export function BuildSendDraftSubmission(
  draft: InboxComposerDraftState,
  validation: InboxComposerValidation,
): InboxSendDraftSubmission {
  const messageKind: InboxSendDraftSubmission['MessageKind'] =
    draft.Mode === 'compose'
      ? 'Original'
      : draft.Mode === 'replyAll'
        ? 'Reply All'
        : draft.Mode === 'forward'
          ? 'Forward'
          : 'Reply';
  const isChatDraftReply = Boolean(
    draft.IsChatReply && draft.Mode !== 'forward' && draft.Mode !== 'compose',
  );
  const recipients = isChatDraftReply
    ? []
    : normalizeSubmittedRecipients([...draft.To, ...draft.CC, ...draft.BCC], validation);
  const normalizedBodyHtml = normalizeSubmittedBodyHtml(draft.BodyHTML);
  return {
    MessageID: draft.SourceDraftMessageID ?? '',
    AccountID: draft.AccountID,
    ...(draft.ThreadID ? { ThreadID: draft.ThreadID } : {}),
    MessageKind: messageKind,
    Recipients: recipients,
    Subject: draft.Subject.trim(),
    BodyPlainText: draft.BodyPlainText.trim(),
    ...(normalizedBodyHtml ? { BodyHTML: normalizedBodyHtml } : {}),
    Attachments: [...draft.Attachments],
    ...(validation.EffectiveAudienceHash ? { ExpectedAudienceHash: validation.EffectiveAudienceHash } : {}),
    ExternalAcknowledged: Boolean(draft.ExternalAcknowledged),
    ...(isChatDraftReply ? { IsChatReply: true } : {}),
  };
}
