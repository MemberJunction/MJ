import { randomUUID } from 'node:crypto';
import { EscapeSQLString, RegisterClass, UUIDsEqual } from '@memberjunction/global';
import { LogError, RunView } from '@memberjunction/core';
import {
  BuildSnoozeMirrorCacheKey,
  GetSnoozeMirrorProviderScope,
  IsSnoozeMirrorFolderName,
  MirrorGmailMessagesToSnoozeLabel,
  ParseMessageSnoozeMirror,
  RestoreGmailMirroredSnoozedMessages,
  SNOOZE_MIRROR_HTTP_TIMEOUT_MS,
  type GmailMessageLabelsProbe,
  type GmailSnoozeLabelDescriptor,
  type InboxSnoozeMirrorOutcome,
  type InboxSnoozeMirrorTarget,
} from './snooze-mirror-helpers.js';
import { DefaultUserDelegatedOAuthTokenResolver } from '@memberjunction/core-actions';
import {
  DEFAULT_MAX_OUTBOUND_ATTACHMENT_BYTES,
  DEFAULT_MAX_OUTBOUND_ATTACHMENT_COUNT,
  HasInboxRichFormattingOrLineBreaks,
  InferAttachmentMimeType,
  SniffSafeRasterImageMime,
  NormalizeOutboundInboxHtml,
  NormalizePlainTextBody,
  RenderInboxMarkdownToSafeHtml,
  UNSUPPORTED_REACTION_CAPABILITIES,
  type InboxMeetingInviteModel,
} from '@memberjunction/inbox-core';
import { MAX_ICS_INPUT_BYTES, ParseIcsCalendarInvite } from '../parsers/ics-parser.js';
import {
  ExtractVerifiedNotificationDedupFromHeaders,
  SanitizeAllowedOutboundNotificationHeaders,
} from '../feed/notification-email-dedup.js';
import type { MJInboxAccountEntity } from '@memberjunction/core-entities';
import { type InboxRecipient } from '../crypto/inbox-crypto.js';
import { IsPlaceholderProviderMessageId } from '../entities/inbox-server-scope.js';
import { SanitizeInboxSyncErrorMessage } from '../engine/inbox-background-sync-policy.js';
import {
  ParseEmailReferencesHeader,
  PreserveEmailBranchThreadIdOnReceipt,
  StripEmailThreadBranchSuffix,
} from './inbox-email-branching.js';
import {
  AudienceAwareChannelProviderBase,
  BaseInboxChannelProvider,
  ClassifyProviderFailureKind,
  IsSafeAttachmentThumbnailMime,
  MAX_ATTACHMENT_THUMBNAIL_BYTES,
  ClassifyRecipientsServerSide,
  ComputeMergedSourceTags,
  InboxChannelError,
  ParseRetryAfterSeconds,
  ParseAccountSourceSyncOptions,
  PersistNormalizedSyncItems,
  ReconcileExistingMessagesReadState,
  ResolveEffectiveSyncReceivedAfter,
  StripHtmlToPlainText,
  type InboxAccountFolderInfo,
  type InboxAttachmentContentResult,
  type InboxChannelActionInput,
  type InboxChannelActionResult,
  type InboxChannelCapabilities,
  type InboxChannelProviderContext,
  type InboxChannelSyncResult,
  type InboxEmptyTrashProviderResult,
  type InboxListDeletedItemsProviderResult,
  type InboxDispatchInput,
  type InboxDispatchReceipt,
  type InboxExecuteProviderActionInput,
  type InboxExecuteProviderActionResult,
  type InboxGetSourceTagsInput,
  type InboxGetSourceTagsResult,
  type InboxMessageReadStateUpdate,
  type InboxOutboundAttachment,
  type InboxSetSourceTagsInput,
  type InboxSetSourceTagsResult,
  type InboxSourceTag,
  type NormalizedSyncItem,
  type PersistedInboxAttachmentMetadata,
  type ProviderActionDescriptor,
} from './base-channel-provider.js';

/** Base REST endpoint for authenticated Gmail API v1 delegated user operations. */
export const GMAIL_API_BASE_URL = 'https://gmail.googleapis.com/gmail/v1/users/me';

/** Default Gmail label allowlist when `SyncPolicyJSON.includedFolders` is unset or empty. */
export const DEFAULT_GMAIL_INCLUDED_FOLDERS: ReadonlyArray<string> = ['INBOX'];

/** Page size for Gmail `messages.list` requests matching Outlook Graph batching bounds. */
const GMAIL_SYNC_PAGE_SIZE = 50; // Keeps each Gmail message list response bounded and predictable

/** Maximum pages walked per label in a single `SyncAccount` full-list pass. */
const GMAIL_MAX_SYNC_PAGES = 100; // Guards against runaway pagination tokens on large mailboxes

/** Maximum pages walked during an incremental `history.list` pass. */
const GMAIL_MAX_HISTORY_PAGES = 100; // Bounds incremental history traversal per sync invocation

/** Concurrent `messages.get(minimal)` fetches per batch when reconciling Gmail UNREAD history events. */
const GMAIL_READ_RECONCILE_CONCURRENCY = 10; // Bounds concurrent Gmail REST calls while keeping bulk read-state sync fast

/** RFC 2045 maximum line length for MIME base64-encoded body and attachment chunks. */
const MIME_BASE64_LINE_LENGTH = 76; // RFC 2045 section 6.8 base64 line width

/** Maximum HTTP error body characters included in Gmail API diagnostic error messages. */
const GMAIL_ERROR_SNIPPET_LENGTH = 200; // Prevents oversized raw HTML/JSON error responses in logs

/** Base64 quantum width used to compute RFC 4648 padding when normalizing base64url payloads. */
const BASE64_QUANTUM_LENGTH = 4; // RFC 4648 base64 block alignment

/** Gmail system labels excluded from sync and folder enumeration so unsent drafts, trash, and spam are never ingested. */
const GMAIL_EXCLUDED_SYSTEM_LABELS = new Set<string>(['DRAFT', 'TRASH', 'SPAM']);

/** Canonical Gmail system label IDs that must never be exposed as mutable user tags or removed during tag replacement. */
const GMAIL_SYSTEM_LABEL_IDS = new Set<string>([
  'INBOX',
  'UNREAD',
  'SENT',
  'DRAFT',
  'TRASH',
  'SPAM',
  'STARRED',
  'IMPORTANT',
  'CHAT',
  'CATEGORY_PERSONAL',
  'CATEGORY_SOCIAL',
  'CATEGORY_PROMOTIONS',
  'CATEGORY_UPDATES',
  'CATEGORY_FORUMS',
]);

/** Well-known human-readable display names for Gmail system labels. */
const GMAIL_SYSTEM_LABEL_DISPLAY_NAMES: Readonly<Record<string, string>> = {
  INBOX: 'Inbox',
  SENT: 'Sent',
  STARRED: 'Starred',
  IMPORTANT: 'Important',
  UNREAD: 'Unread',
  CHAT: 'Chat',
  CATEGORY_PERSONAL: 'Primary',
  CATEGORY_SOCIAL: 'Social',
  CATEGORY_PROMOTIONS: 'Promotions',
  CATEGORY_UPDATES: 'Updates',
  CATEGORY_FORUMS: 'Forums',
};

/** Declarative Gmail provider actions exposed via `GetDeclaredActions` and `ExecuteProviderAction`. */
export const GMAIL_DECLARED_ACTIONS: ReadonlyArray<ProviderActionDescriptor> = [
  {
    ActionKey: 'gmail.applyLabels',
    DisplayName: 'Apply Labels',
    Description: 'Add, remove, or replace Gmail user labels on message(s) while preserving system labels.',
    SemanticAlias: 'SyncCategory',
    RiskLevel: 'LocalMutation',
    SupportsUndo: true,
    Params: [
      {
        Name: 'labels',
        Label: 'Labels',
        Type: 'label',
        Required: true,
      },
      {
        Name: 'mode',
        Label: 'Update Mode',
        Type: 'enum',
        Required: false,
        Options: [
          { Value: 'add', Label: 'Add' },
          { Value: 'remove', Label: 'Remove' },
          { Value: 'replace', Label: 'Replace' },
        ],
      },
    ],
  },
  {
    ActionKey: 'gmail.archive',
    DisplayName: 'Archive / Move Bucket',
    Description: 'Archive message(s) by removing the INBOX label, or optionally move into a target Gmail label.',
    SemanticAlias: 'MoveBucket',
    RiskLevel: 'LocalMutation',
    SupportsUndo: true,
    Params: [
      {
        Name: 'folder',
        Label: 'Target Label (optional)',
        Type: 'folder',
        Required: false,
        DynamicOptionsSource: 'ListAccountFolders',
      },
    ],
  },
  {
    ActionKey: 'gmail.star',
    DisplayName: 'Star for Follow-Up',
    Description: 'Add or remove the Gmail STARRED label on message(s) for follow-up tracking.',
    SemanticAlias: 'FlagForFollowUp',
    RiskLevel: 'LocalMutation',
    SupportsUndo: true,
    Params: [
      {
        Name: 'starred',
        Label: 'Starred',
        Type: 'boolean',
        Required: false,
      },
    ],
  },
];

interface GmailLabelColor {
  textColor?: string;
  backgroundColor?: string;
}

interface GmailLabelResource {
  id: string;
  name: string;
  type?: 'system' | 'user' | string;
  messagesTotal?: number;
  messagesUnread?: number;
  threadsTotal?: number;
  threadsUnread?: number;
  color?: GmailLabelColor;
}

interface GmailLabelListResponse {
  labels?: GmailLabelResource[];
}

interface GmailMessageStub {
  id: string;
  threadId?: string;
}

interface GmailMessageListResponse {
  messages?: GmailMessageStub[];
  nextPageToken?: string;
  resultSizeEstimate?: number;
}

interface GmailHistoryMessageAdded {
  message?: GmailMessageStub & { labelIds?: string[] };
}

interface GmailHistoryLabelChange {
  message?: GmailMessageStub & { labelIds?: string[] };
  labelIds?: string[];
}

interface GmailHistoryRecord {
  id?: string;
  messagesAdded?: GmailHistoryMessageAdded[];
  labelsAdded?: GmailHistoryLabelChange[];
  labelsRemoved?: GmailHistoryLabelChange[];
}

interface GmailHistoryListResponse {
  history?: GmailHistoryRecord[];
  historyId?: string;
  nextPageToken?: string;
}

export interface GmailMessageHeader {
  name?: string;
  value?: string;
}

export interface GmailMessagePartBody {
  attachmentId?: string;
  size?: number;
  data?: string;
}

export interface GmailMessagePart {
  partId?: string;
  mimeType?: string;
  filename?: string;
  headers?: GmailMessageHeader[];
  body?: GmailMessagePartBody;
  parts?: GmailMessagePart[];
}

interface GmailMessageResource {
  id: string;
  threadId?: string;
  labelIds?: string[];
  snippet?: string;
  historyId?: string;
  internalDate?: string;
  payload?: GmailMessagePart;
}

interface GmailAttachmentResponse {
  attachmentId?: string;
  size?: number;
  data?: string;
}

interface GmailSendResponse {
  id: string;
  threadId?: string;
  labelIds?: string[];
}

interface GmailResolvedAuth {
  AccessToken: string;
  Mailbox: string;
}

interface GmailLabelCatalog {
  Labels: GmailLabelResource[];
  ById: Map<string, GmailLabelResource>;
  UserByLowerName: Map<string, GmailLabelResource>;
  AllByLowerName: Map<string, GmailLabelResource>;
}

interface ParsedGmailCursor {
  HistoryId: string | null;
  RetryFullSync: boolean;
  PendingStartHistoryId: string | null;
  PendingHistoryPageToken: string | null;
  PendingFullListLabelIndex: number | null;
  PendingFullListPageToken: string | null;
  PendingFullListAnchorHistoryId: string | null;
}

interface GmailHttpError extends Error {
  StatusCode: number;
  BodySnippet: string;
  HealthStatus: MJInboxAccountEntity['HealthStatus'];
  RetryAfterSeconds?: number;
}

/**
 * Convert a Gmail base64url string (`-` / `_`, optional padding) into standard RFC 4648 base64.
 */
export function ConvertGmailBase64UrlToBase64(base64Url: string): string {
  const cleaned = base64Url.replace(/\s+/g, '').replace(/-/g, '+').replace(/_/g, '/');
  if (!cleaned) {
    return '';
  }
  const remainder = cleaned.length % BASE64_QUANTUM_LENGTH;
  if (remainder === 0) {
    return cleaned;
  }
  return cleaned + '='.repeat(BASE64_QUANTUM_LENGTH - remainder);
}

/**
 * Decode a Gmail base64url string into raw bytes.
 */
export function DecodeGmailBase64UrlToBuffer(base64Url: string): Buffer {
  const stdBase64 = ConvertGmailBase64UrlToBase64(base64Url);
  return stdBase64 ? Buffer.from(stdBase64, 'base64') : Buffer.alloc(0);
}

/**
 * Decode a Gmail base64url string into a UTF-8 string.
 */
export function DecodeGmailBase64UrlToUtf8(base64Url: string): string {
  return DecodeGmailBase64UrlToBuffer(base64Url).toString('utf8');
}

/**
 * Encode raw bytes into Gmail's unpadded RFC 4648 §5 base64url representation.
 */
export function EncodeBufferToGmailBase64Url(buf: Buffer): string {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/**
 * Parse `SyncPolicyJSON.includedFolders` for Gmail accounts, defaulting strictly to `['INBOX']`
 * when unset, malformed, or empty so Gmail sync never pulls All Mail / Archive unexpectedly.
 */
export function ParseGmailIncludedFolders(syncPolicyJson: string | null | undefined): string[] {
  if (!syncPolicyJson || !syncPolicyJson.trim()) {
    return [...DEFAULT_GMAIL_INCLUDED_FOLDERS];
  }
  try {
    const parsed: unknown = JSON.parse(syncPolicyJson);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return [...DEFAULT_GMAIL_INCLUDED_FOLDERS];
    }
    const obj = parsed as { includedFolders?: unknown; IncludedFolders?: unknown };
    const rawList = Array.isArray(obj.includedFolders)
      ? obj.includedFolders
      : Array.isArray(obj.IncludedFolders)
        ? obj.IncludedFolders
        : null;
    if (!rawList) {
      return [...DEFAULT_GMAIL_INCLUDED_FOLDERS];
    }
    const cleaned = rawList
      .filter((item): item is string => typeof item === 'string' && item.trim().length > 0)
      .map((item) => {
        const trimmed = item.trim();
        return trimmed.toLowerCase() === 'inbox' ? 'INBOX' : trimmed;
      });
    return cleaned.length > 0 ? cleaned : [...DEFAULT_GMAIL_INCLUDED_FOLDERS];
  } catch {
    return [...DEFAULT_GMAIL_INCLUDED_FOLDERS];
  }
}

/**
 * Decode RFC 2047 encoded-words (`=?UTF-8?B?...?=` and `=?UTF-8?Q?...?=`) in email headers.
 */
export function DecodeRfc2047EncodedWords(input: string): string {
  if (!input || !input.includes('=?')) {
    return input;
  }
  const collapsed = input.replace(/(\?=)\s+(=\?)/g, '$1$2');
  return collapsed.replace(
    /=\?([^?]+)\?([bBqQ])\?([^?]*)\?=/g,
    (fullMatch, _charset: string, encoding: string, encodedText: string) => {
      try {
        if (encoding.toUpperCase() === 'B') {
          return Buffer.from(encodedText, 'base64').toString('utf8');
        }
        const bytes: number[] = [];
        for (let i = 0; i < encodedText.length; i++) {
          const ch = encodedText[i];
          if (ch === '_') {
            bytes.push(0x20);
          } else if (ch === '=' && i + 2 < encodedText.length) {
            const hex = encodedText.slice(i + 1, i + 3);
            const parsed = Number.parseInt(hex, 16);
            if (!Number.isNaN(parsed)) {
              bytes.push(parsed);
              i += 2;
              continue;
            }
            bytes.push(ch.charCodeAt(0));
          } else {
            bytes.push(ch.charCodeAt(0));
          }
        }
        return Buffer.from(bytes).toString('utf8');
      } catch {
        return fullMatch;
      }
    },
  );
}

/**
 * Parse a single RFC 5322 mailbox header entry (e.g. `"Jane Doe" <jane@example.com>` or `jane@example.com`).
 */
export function ParseRfc5322Address(raw: string): { Name: string | null; Address: string } | null {
  const decoded = DecodeRfc2047EncodedWords(raw).trim();
  if (!decoded) {
    return null;
  }
  const angleMatch = /^(.*?)<\s*([^<>@\s]+@[^<>@\s]+)\s*>\s*$/.exec(decoded);
  if (angleMatch) {
    const rawName = angleMatch[1].trim().replace(/^"(.*)"$/, '$1').replace(/\\(["\\])/g, '$1').trim();
    const address = angleMatch[2].trim();
    return {
      Name: rawName.length > 0 ? rawName : null,
      Address: address,
    };
  }
  const bareMatch = /^([^\s<>@]+@[^\s<>@]+)$/.exec(decoded.replace(/^<|>$/g, '').trim());
  if (bareMatch) {
    return {
      Name: null,
      Address: bareMatch[1].trim(),
    };
  }
  return null;
}

/**
 * Split and parse a comma-separated RFC 5322 address list while respecting quoted display names.
 */
export function ParseRfc5322AddressList(raw: string | null | undefined): Array<{ Name: string | null; Address: string }> {
  if (!raw || !raw.trim()) {
    return [];
  }
  const tokens: string[] = [];
  let current = '';
  let inQuotes = false;
  let escaped = false;
  let angleDepth = 0;

  for (let i = 0; i < raw.length; i++) {
    const ch = raw[i];
    if (escaped) {
      current += ch;
      escaped = false;
      continue;
    }
    if (ch === '\\' && inQuotes) {
      current += ch;
      escaped = true;
      continue;
    }
    if (ch === '"') {
      inQuotes = !inQuotes;
      current += ch;
      continue;
    }
    if (!inQuotes) {
      if (ch === '<') angleDepth++;
      else if (ch === '>' && angleDepth > 0) angleDepth--;
      else if (ch === ',' && angleDepth === 0) {
        if (current.trim()) tokens.push(current.trim());
        current = '';
        continue;
      }
    }
    current += ch;
  }
  if (current.trim()) {
    tokens.push(current.trim());
  }

  const out: Array<{ Name: string | null; Address: string }> = [];
  for (const token of tokens) {
    const parsed = ParseRfc5322Address(token);
    if (parsed) {
      out.push(parsed);
    }
  }
  return out;
}

function getGmailHeaderValue(headers: ReadonlyArray<GmailMessageHeader> | undefined, name: string): string | null {
  if (!headers || headers.length === 0) {
    return null;
  }
  const target = name.toLowerCase();
  for (const header of headers) {
    if (header.name && header.name.toLowerCase() === target && typeof header.value === 'string') {
      return header.value;
    }
  }
  return null;
}

function normalizeGmailContentId(raw: string | null | undefined): string {
  if (!raw) return '';
  let cleaned = raw.trim();
  if (/^cid:/i.test(cleaned)) {
    cleaned = cleaned.slice(4).trim();
  }
  if (cleaned.startsWith('<') && cleaned.endsWith('>')) {
    cleaned = cleaned.slice(1, -1).trim();
  }
  return cleaned.toLowerCase();
}

export interface GmailCalendarAttachmentRef {
  AttachmentID: string;
  FileName: string;
  SizeBytes: number;
}

/**
 * Recursively extract `text/plain`, `text/html`, inline `text/calendar` MIME parts,
 * `.ics` calendar attachment references, downloadable attachments, and inline `cid:`
 * image metadata from a Gmail MIME tree.
 */
export function ExtractGmailMimeContent(payload: GmailMessagePart | undefined): {
  PlainText: string;
  HtmlBody: string | null;
  Attachments: PersistedInboxAttachmentMetadata[];
  InlineCalendarParts: string[];
  CalendarAttachments: GmailCalendarAttachmentRef[];
} {
  const plainParts: string[] = [];
  const htmlParts: string[] = [];
  const inlineCalendarParts: string[] = [];
  const calendarAttachments: GmailCalendarAttachmentRef[] = [];
  const attachments: PersistedInboxAttachmentMetadata[] = [];

  const visit = (part: GmailMessagePart | undefined): void => {
    if (!part) return;
    const mimeType = (part.mimeType ?? '').toLowerCase().trim();
    const filename = (part.filename ?? '').trim();
    const disposition = (getGmailHeaderValue(part.headers, 'Content-Disposition') ?? '').toLowerCase();
    const contentId = getGmailHeaderValue(part.headers, 'Content-ID');
    const normalizedCid = normalizeGmailContentId(contentId);
    const isAttachmentDisposition = disposition.startsWith('attachment');
    const isPureInline =
      !isAttachmentDisposition &&
      Boolean(normalizedCid) &&
      (disposition.startsWith('inline') || mimeType.startsWith('image/'));
    const isCalendarMime =
      mimeType === 'text/calendar' ||
      mimeType === 'application/ics' ||
      filename.toLowerCase().endsWith('.ics');

    if (part.body?.attachmentId && (filename || isPureInline || isCalendarMime)) {
      const resolvedName = filename ? DecodeRfc2047EncodedWords(filename) : normalizedCid || (isCalendarMime ? 'invite.ics' : 'inline-image');
      const sizeBytes = typeof part.body.size === 'number' && part.body.size >= 0 ? part.body.size : 0;
      if (isCalendarMime && sizeBytes <= MAX_ICS_INPUT_BYTES) {
        calendarAttachments.push({
          AttachmentID: part.body.attachmentId,
          FileName: resolvedName,
          SizeBytes: sizeBytes,
        });
      }
      // Unnamed `text/calendar` alternative parts are parsed for invite metadata only — avoid
      // duplicating Gmail's separate named `invite.ics` (`application/ics`) in visible attachments.
      if (filename || isPureInline || !isCalendarMime) {
        attachments.push({
          ID: part.body.attachmentId,
          FileName: resolvedName,
          ContentType: mimeType || 'application/octet-stream',
          SizeBytes: sizeBytes,
          IsInline: isPureInline,
          ...(normalizedCid ? { ContentID: normalizedCid } : {}),
        });
      }
    } else if (isCalendarMime && part.body?.data) {
      inlineCalendarParts.push(DecodeGmailBase64UrlToUtf8(part.body.data));
    } else if (!filename && !isAttachmentDisposition && part.body?.data) {
      if (mimeType === 'text/plain') {
        plainParts.push(DecodeGmailBase64UrlToUtf8(part.body.data));
      } else if (mimeType === 'text/html') {
        htmlParts.push(DecodeGmailBase64UrlToUtf8(part.body.data));
      }
    }

    if (Array.isArray(part.parts)) {
      for (const child of part.parts) {
        visit(child);
      }
    }
  };

  visit(payload);

  const htmlBody = htmlParts.length > 0 ? htmlParts.join('\n') : null;
  const rawPlain = plainParts.length > 0 ? plainParts.join('\n') : '';
  const plainText = rawPlain.trim().length > 0 ? rawPlain : htmlBody ? StripHtmlToPlainText(htmlBody) : '';

  return {
    PlainText: plainText,
    HtmlBody: htmlBody,
    Attachments: attachments,
    InlineCalendarParts: inlineCalendarParts,
    CalendarAttachments: calendarAttachments,
  };
}

function sanitizeHeaderValue(value: string): string {
  return value.replace(/[\r\n]+/g, ' ').trim();
}

function encodeRfc2047IfNeeded(value: string): string {
  const sanitized = sanitizeHeaderValue(value);
  if (!sanitized) {
    return '';
  }
  const hasNonAscii = /[^\x20-\x7e]/.test(sanitized);
  if (!hasNonAscii) {
    return sanitized;
  }
  return `=?UTF-8?B?${Buffer.from(sanitized, 'utf8').toString('base64')}?=`;
}

function formatRfc5322Recipient(recipient: Pick<InboxRecipient, 'Name' | 'Address'>): string {
  const address = sanitizeHeaderValue(recipient.Address);
  const rawName = recipient.Name ? sanitizeHeaderValue(recipient.Name) : '';
  if (!rawName || rawName.toLowerCase() === address.toLowerCase()) {
    return address;
  }
  if (/[^\x20-\x7e]/.test(rawName)) {
    return `${encodeRfc2047IfNeeded(rawName)} <${address}>`;
  }
  const needsQuotes = /[",;<>@:\\()[\]]/.test(rawName);
  const formattedName = needsQuotes
    ? `"${rawName.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
    : rawName;
  return `${formattedName} <${address}>`;
}

function wrapBase64(base64: string): string {
  const cleaned = base64.replace(/\s+/g, '');
  if (!cleaned) {
    return '';
  }
  const lines: string[] = [];
  for (let i = 0; i < cleaned.length; i += MIME_BASE64_LINE_LENGTH) {
    lines.push(cleaned.slice(i, i + MIME_BASE64_LINE_LENGTH));
  }
  return lines.join('\r\n');
}

function sanitizeMimeFilename(filename: string): string {
  return sanitizeHeaderValue(filename).replace(/["\\]/g, '_') || 'attachment';
}

export interface BuildGmailRfc2822MessageParams {
  From: string;
  To: ReadonlyArray<InboxRecipient>;
  CC?: ReadonlyArray<InboxRecipient>;
  BCC?: ReadonlyArray<InboxRecipient>;
  Subject: string;
  BodyPlainText: string;
  BodyHTML?: string | null;
  InReplyTo?: string | null;
  References?: string | null;
  CorrelationThreadID?: string | null;
  CorrelationMessageID?: string | null;
  ExtraHeaders?: Record<string, string>;
  Attachments?: ReadonlyArray<InboxOutboundAttachment>;
  BoundarySeed?: string;
  Date?: Date;
}

/**
 * Compose a standards-compliant RFC 2822 / MIME message for Gmail `messages.send`,
 * supporting threading headers (`In-Reply-To`, `References`), MJ correlation headers
 * (`X-MJ-Thread-ID`, `X-MJ-Message-ID`), `multipart/alternative` HTML+text, and
 * `multipart/mixed` file attachments.
 */
export function BuildGmailRfc2822Message(params: BuildGmailRfc2822MessageParams): {
  RawMessage: string;
  InternetMessageID: string;
} {
  const fromAddress = sanitizeHeaderValue(params.From);
  const fromDomain = fromAddress.includes('@') ? fromAddress.split('@')[1]!.trim() || 'memberjunction.local' : 'memberjunction.local';
  const seed = params.BoundarySeed?.trim() || randomUUID().replace(/-/g, '');
  const internetMessageId = `<mj-inbox.${seed}@${fromDomain}>`;
  const sendDate = params.Date ?? new Date();

  const headers: string[] = [`From: ${fromAddress}`];
  if (params.To.length > 0) {
    headers.push(`To: ${params.To.map((r) => formatRfc5322Recipient(r)).join(', ')}`);
  }
  if (params.CC && params.CC.length > 0) {
    headers.push(`Cc: ${params.CC.map((r) => formatRfc5322Recipient(r)).join(', ')}`);
  }
  if (params.BCC && params.BCC.length > 0) {
    headers.push(`Bcc: ${params.BCC.map((r) => formatRfc5322Recipient(r)).join(', ')}`);
  }
  headers.push(`Subject: ${encodeRfc2047IfNeeded(params.Subject)}`);
  headers.push(`Date: ${sendDate.toUTCString()}`);
  headers.push(`Message-ID: ${internetMessageId}`);
  if (params.InReplyTo && sanitizeHeaderValue(params.InReplyTo)) {
    headers.push(`In-Reply-To: ${sanitizeHeaderValue(params.InReplyTo)}`);
  }
  if (params.References && sanitizeHeaderValue(params.References)) {
    headers.push(`References: ${sanitizeHeaderValue(params.References)}`);
  }
  if (params.CorrelationThreadID && sanitizeHeaderValue(params.CorrelationThreadID)) {
    headers.push(`X-MJ-Thread-ID: ${sanitizeHeaderValue(params.CorrelationThreadID)}`);
  }
  if (params.CorrelationMessageID && sanitizeHeaderValue(params.CorrelationMessageID)) {
    headers.push(`X-MJ-Message-ID: ${sanitizeHeaderValue(params.CorrelationMessageID)}`);
  }
  const safeExtraHeaders = SanitizeAllowedOutboundNotificationHeaders(params.ExtraHeaders);
  if (safeExtraHeaders) {
    for (const [name, val] of Object.entries(safeExtraHeaders)) {
      const safeVal = sanitizeHeaderValue(val);
      if (safeVal) {
        headers.push(`${name}: ${safeVal}`);
      }
    }
  }
  headers.push('MIME-Version: 1.0');

  const hasHtml = Boolean(params.BodyHTML && params.BodyHTML.trim().length > 0);
  const attachments = params.Attachments ?? [];
  const hasAttachments = attachments.length > 0;
  const encodedPlain = wrapBase64(Buffer.from(params.BodyPlainText ?? '', 'utf8').toString('base64'));
  const encodedHtml = hasHtml ? wrapBase64(Buffer.from(params.BodyHTML ?? '', 'utf8').toString('base64')) : '';

  const buildAlternativeBlock = (altBoundary: string): string =>
    [
      `--${altBoundary}`,
      'Content-Type: text/plain; charset="UTF-8"',
      'Content-Transfer-Encoding: base64',
      '',
      encodedPlain,
      `--${altBoundary}`,
      'Content-Type: text/html; charset="UTF-8"',
      'Content-Transfer-Encoding: base64',
      '',
      encodedHtml,
      `--${altBoundary}--`,
    ].join('\r\n');

  if (!hasAttachments && !hasHtml) {
    headers.push('Content-Type: text/plain; charset="UTF-8"');
    headers.push('Content-Transfer-Encoding: base64');
    return {
      RawMessage: `${headers.join('\r\n')}\r\n\r\n${encodedPlain}`,
      InternetMessageID: internetMessageId,
    };
  }

  if (!hasAttachments && hasHtml) {
    const altBoundary = `mj_alt_${seed}`;
    headers.push(`Content-Type: multipart/alternative; boundary="${altBoundary}"`);
    return {
      RawMessage: `${headers.join('\r\n')}\r\n\r\n${buildAlternativeBlock(altBoundary)}`,
      InternetMessageID: internetMessageId,
    };
  }

  const mixedBoundary = `mj_mixed_${seed}`;
  headers.push(`Content-Type: multipart/mixed; boundary="${mixedBoundary}"`);
  const parts: string[] = [];

  if (hasHtml) {
    const altBoundary = `mj_alt_${seed}`;
    parts.push(
      [
        `--${mixedBoundary}`,
        `Content-Type: multipart/alternative; boundary="${altBoundary}"`,
        '',
        buildAlternativeBlock(altBoundary),
      ].join('\r\n'),
    );
  } else {
    parts.push(
      [
        `--${mixedBoundary}`,
        'Content-Type: text/plain; charset="UTF-8"',
        'Content-Transfer-Encoding: base64',
        '',
        encodedPlain,
      ].join('\r\n'),
    );
  }

  for (const att of attachments) {
    const safeName = sanitizeMimeFilename(att.FileName);
    const contentType = sanitizeHeaderValue(att.ContentType || 'application/octet-stream');
    parts.push(
      [
        `--${mixedBoundary}`,
        `Content-Type: ${contentType}; name="${safeName}"`,
        `Content-Disposition: attachment; filename="${safeName}"`,
        'Content-Transfer-Encoding: base64',
        '',
        wrapBase64(att.ContentBase64),
      ].join('\r\n'),
    );
  }
  parts.push(`--${mixedBoundary}--`);

  return {
    RawMessage: `${headers.join('\r\n')}\r\n\r\n${parts.join('\r\n')}`,
    InternetMessageID: internetMessageId,
  };
}

function isGmailSystemLabel(label: GmailLabelResource | undefined, labelId: string): boolean {
  if (label?.type?.toLowerCase() === 'system') {
    return true;
  }
  return GMAIL_SYSTEM_LABEL_IDS.has(labelId.trim().toUpperCase());
}

function parseGmailCursor(syncCursorJson: string | null | undefined, forceFullSync: boolean): ParsedGmailCursor {
  const empty: ParsedGmailCursor = {
    HistoryId: null,
    RetryFullSync: false,
    PendingStartHistoryId: null,
    PendingHistoryPageToken: null,
    PendingFullListLabelIndex: null,
    PendingFullListPageToken: null,
    PendingFullListAnchorHistoryId: null,
  };
  if (forceFullSync || !syncCursorJson || !syncCursorJson.trim()) {
    return empty;
  }
  try {
    const parsed: unknown = JSON.parse(syncCursorJson);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return empty;
    }
    const obj = parsed as {
      historyId?: unknown;
      retryFullSync?: unknown;
      pendingStartHistoryId?: unknown;
      pendingHistoryPageToken?: unknown;
      pendingFullListLabelIndex?: unknown;
      pendingFullListPageToken?: unknown;
      pendingFullListAnchorHistoryId?: unknown;
    };
    const historyId =
      typeof obj.historyId === 'string' && /^\d+$/.test(obj.historyId.trim())
        ? obj.historyId.trim()
        : null;
    const pendingStartHistoryId =
      typeof obj.pendingStartHistoryId === 'string' && /^\d+$/.test(obj.pendingStartHistoryId.trim())
        ? obj.pendingStartHistoryId.trim()
        : null;
    const pendingHistoryPageToken =
      typeof obj.pendingHistoryPageToken === 'string' && obj.pendingHistoryPageToken.trim().length > 0
        ? obj.pendingHistoryPageToken.trim()
        : null;
    const pendingFullListLabelIndex =
      typeof obj.pendingFullListLabelIndex === 'number' &&
      Number.isInteger(obj.pendingFullListLabelIndex) &&
      obj.pendingFullListLabelIndex >= 0
        ? obj.pendingFullListLabelIndex
        : null;
    const pendingFullListPageToken =
      typeof obj.pendingFullListPageToken === 'string' && obj.pendingFullListPageToken.trim().length > 0
        ? obj.pendingFullListPageToken.trim()
        : null;
    const pendingFullListAnchorHistoryId =
      typeof obj.pendingFullListAnchorHistoryId === 'string' &&
      /^\d+$/.test(obj.pendingFullListAnchorHistoryId.trim())
        ? obj.pendingFullListAnchorHistoryId.trim()
        : null;
    return {
      HistoryId: historyId,
      RetryFullSync: obj.retryFullSync === true,
      PendingStartHistoryId: pendingStartHistoryId,
      PendingHistoryPageToken: pendingHistoryPageToken,
      PendingFullListLabelIndex: pendingFullListLabelIndex,
      PendingFullListPageToken: pendingFullListPageToken,
      PendingFullListAnchorHistoryId: pendingFullListAnchorHistoryId,
    };
  } catch {
    return empty;
  }
}

function maxNumericHistoryId(current: string | null, candidate: string | null | undefined): string | null {
  if (!candidate || !/^\d+$/.test(candidate.trim())) {
    return current;
  }
  const trimmed = candidate.trim();
  if (!current) {
    return trimmed;
  }
  return BigInt(trimmed) > BigInt(current) ? trimmed : current;
}

function mergeHistoryIdIntoCursorJson(
  baseCursorJson: string | null | undefined,
  historyId: string | null,
  pendingResume?: { StartHistoryId: string; PageToken: string } | null,
  pendingFullListResume?: { LabelIndex: number; PageToken: string; AnchorHistoryId: string | null } | null,
): string | null {
  let obj: Record<string, unknown> = {};
  if (baseCursorJson && baseCursorJson.trim()) {
    try {
      const parsed: unknown = JSON.parse(baseCursorJson);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        obj = { ...(parsed as Record<string, unknown>) };
      }
    } catch {
      obj = {};
    }
  }
  if (historyId) {
    obj['historyId'] = historyId;
  } else {
    delete obj['historyId'];
  }
  if (pendingResume && pendingResume.StartHistoryId && pendingResume.PageToken) {
    obj['pendingStartHistoryId'] = pendingResume.StartHistoryId;
    obj['pendingHistoryPageToken'] = pendingResume.PageToken;
  } else {
    delete obj['pendingStartHistoryId'];
    delete obj['pendingHistoryPageToken'];
  }
  if (pendingFullListResume && pendingFullListResume.PageToken) {
    obj['pendingFullListLabelIndex'] = pendingFullListResume.LabelIndex;
    obj['pendingFullListPageToken'] = pendingFullListResume.PageToken;
    if (pendingFullListResume.AnchorHistoryId) {
      obj['pendingFullListAnchorHistoryId'] = pendingFullListResume.AnchorHistoryId;
    } else {
      delete obj['pendingFullListAnchorHistoryId'];
    }
  } else {
    delete obj['pendingFullListLabelIndex'];
    delete obj['pendingFullListPageToken'];
    delete obj['pendingFullListAnchorHistoryId'];
  }
  return Object.keys(obj).length > 0 ? JSON.stringify(obj) : null;
}

function mapHttpStatusToHealth(status: number, fullDetail?: string): MJInboxAccountEntity['HealthStatus'] {
  if (status === 429) return 'Throttled';
  if (status === 401) return 'Reauth Required';
  if (status === 403) {
    // R2-M08: Inspect FULL untruncated response detail before classifying HTTP 403.
    if (
      fullDetail &&
      /rateLimitExceeded|userRateLimitExceeded|quotaExceeded|dailyLimitExceeded|too\s+many\s+requests/i.test(fullDetail)
    ) {
      return 'Throttled';
    }
    if (
      fullDetail &&
      /insufficientPermissions|insufficient_scope|ACCESS_TOKEN_SCOPE_INSUFFICIENT|insufficient\s+authentication\s+scopes|authError|invalid_grant|unauthorized_client/i.test(fullDetail)
    ) {
      return 'Reauth Required';
    }
    // Unrecognized 403 (e.g. policy/transient forbidden) must NOT pause the account for reauth.
    return 'Disconnected';
  }
  return 'Disconnected';
}

function mapHttpStatusToFailureKind(status: number): 'Definite' | 'Unknown' {
  if (status === 400 || status === 401 || status === 403 || status === 404 || status === 422 || status === 429) {
    return 'Definite';
  }
  return 'Unknown';
}

function createGmailHttpError(operation: string, status: number, rawBody: string, statusText: string, retryAfterSeconds?: number): GmailHttpError {
  // Classify from full untruncated response BEFORE redacting/truncating for logs (R2-M08/M02).
  const healthStatus = mapHttpStatusToHealth(status, rawBody);
  const sanitizedSnippet = SanitizeInboxSyncErrorMessage(rawBody.slice(0, GMAIL_ERROR_SNIPPET_LENGTH).trim());
  const detail = (sanitizedSnippet && sanitizedSnippet !== 'Sync failed.' ? sanitizedSnippet : '') || statusText || `HTTP ${status}`;
  const err = new Error(SanitizeInboxSyncErrorMessage(`Gmail API ${operation} failed (HTTP ${status}): ${detail}`)) as GmailHttpError;
  err.StatusCode = status;
  err.BodySnippet = detail;
  err.HealthStatus = healthStatus;
  if (retryAfterSeconds !== undefined) err.RetryAfterSeconds = retryAfterSeconds;
  return err;
}

async function gmailFetchJson<T>(
  accessToken: string,
  pathAndQuery: string,
  operation: string,
  init?: { method?: 'GET' | 'POST' | 'DELETE'; body?: unknown; timeoutMs?: number },
): Promise<T> {
  const url = `${GMAIL_API_BASE_URL}${pathAndQuery}`;
  const method = init?.method ?? 'GET';
  const headers: Record<string, string> = {
    Authorization: `Bearer ${accessToken}`,
    Accept: 'application/json',
  };
  const fetchInit: RequestInit = { method, headers };
  if (init?.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    fetchInit.body = JSON.stringify(init.body);
  }
  if (
    typeof init?.timeoutMs === 'number' &&
    init.timeoutMs > 0 &&
    typeof AbortSignal !== 'undefined' &&
    typeof AbortSignal.timeout === 'function'
  ) {
    fetchInit.signal = AbortSignal.timeout(init.timeoutMs);
  }
  const res = await fetch(url, fetchInit);
  if (!res.ok) {
    const errBody = await res.text().catch(() => '');
    const retryAfterSeconds = ParseRetryAfterSeconds(res.headers.get('retry-after'));
    throw createGmailHttpError(operation, res.status, errBody, res.statusText, retryAfterSeconds);
  }
  if (res.status === 204) {
    return undefined as T;
  }
  const text = await res.text();
  if (!text || !text.trim()) {
    return undefined as T;
  }
  return JSON.parse(text) as T;
}

function isGmailHttpError(err: unknown): err is GmailHttpError {
  return err instanceof Error && 'StatusCode' in err && typeof (err as Partial<GmailHttpError>).StatusCode === 'number';
}

function toInboxChannelError(err: unknown, fallbackMessage: string): InboxChannelError {
  if (err instanceof InboxChannelError) {
    return err;
  }
  if (isGmailHttpError(err)) {
    return new InboxChannelError(
      SanitizeInboxSyncErrorMessage(err.message),
      err.HealthStatus ?? mapHttpStatusToHealth(err.StatusCode, err.BodySnippet),
      mapHttpStatusToFailureKind(err.StatusCode),
      err.RetryAfterSeconds,
    );
  }
  const message = err instanceof Error ? err.message : fallbackMessage;
  return new InboxChannelError(
    SanitizeInboxSyncErrorMessage(message),
    'Disconnected',
    ClassifyProviderFailureKind(message),
  );
}

function extractLabelsParam(params: InboxExecuteProviderActionInput['Params']): string[] {
  const raw = params?.['labels'] ?? params?.['tags'] ?? params?.['categories'];
  if (Array.isArray(raw)) {
    return raw.filter((v): v is string => typeof v === 'string' && v.trim().length > 0).map((v) => v.trim());
  }
  if (typeof raw === 'string') {
    return raw
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
  }
  return [];
}

function resolveStarredParam(params: InboxExecuteProviderActionInput['Params']): boolean {
  if (typeof params?.['starred'] === 'boolean') {
    return params['starred'];
  }
  if (typeof params?.['starred'] === 'string') {
    const lower = params['starred'].trim().toLowerCase();
    if (lower === 'false' || lower === '0' || lower === 'no') return false;
    if (lower === 'true' || lower === '1' || lower === 'yes') return true;
  }
  if (typeof params?.['flagStatus'] === 'string') {
    const status = params['flagStatus'].trim().toLowerCase();
    return status !== 'notflagged' && status !== 'complete';
  }
  return true;
}

function sortGmailFolders(folders: InboxAccountFolderInfo[]): InboxAccountFolderInfo[] {
  const rank = (folder: InboxAccountFolderInfo): number => {
    const idUpper = folder.ID.toUpperCase();
    if (idUpper === 'INBOX') return 0;
    if (idUpper === 'STARRED') return 1;
    if (idUpper === 'IMPORTANT') return 2;
    if (idUpper === 'SENT') return 3;
    if (folder.IsSystemFolder) return 5;
    return 10;
  };
  return [...folders].sort((a, b) => {
    const ra = rank(a);
    const rb = rank(b);
    if (ra !== rb) return ra - rb;
    return a.DisplayName.localeCompare(b.DisplayName);
  });
}

/**
 * First-party Gmail `BaseInboxChannelProvider` driver backed by the Gmail REST API v1
 * using per-user delegated Google OAuth tokens resolved via `DefaultUserDelegatedOAuthTokenResolver`.
 */
@RegisterClass(BaseInboxChannelProvider, 'GmailOAuth')
export class GmailOAuthInboxProvider extends AudienceAwareChannelProviderBase {
  public readonly DriverClass = 'GmailOAuth';
  public readonly Capabilities: InboxChannelCapabilities = {
    Shape: 'Mail',
    ConversationModel: 'email-threaded',
    SupportedReplyModes: ['reply', 'reply-all', 'forward'],
    SupportsRecipientEditing: true,
    SupportsSubjectEditing: true,
    ReactionPalette: [],
    SupportsQuoteReply: true,
    SupportsRichHtml: true,
    SupportsThreads: true,
    ReadState: { Granularity: 'Message', Bidirectional: true },
    SupportsDraftSync: false,
    SupportsAttachments: true,
    SupportsOutboundAttachments: true,
    MaxAttachmentSizeBytes: DEFAULT_MAX_OUTBOUND_ATTACHMENT_BYTES,
    MaxAttachmentCount: DEFAULT_MAX_OUTBOUND_ATTACHMENT_COUNT,
    SupportsCalendar: false,
    SupportsSharedMailbox: false,
    EditableMessages: false,
    PushTransport: 'PubSub',
    CachePolicy: 'EncryptedBodyCache',
    MaxCacheDays: 180,
    DeletionSemantics: 'ProbeConfirmed',
    ExternalAudienceAware: true,
    SupportsProviderSearch: true,
    SupportsReactions: false,
    ReactionCapabilities: { ...UNSUPPORTED_REACTION_CAPABILITIES },
    SupportsSourceTags: true,
    SupportsSourceCorrelationMetadata: false,
    SupportsSnoozeFolderMirror: true,
    SupportsArchive: true,
    SupportsDelete: true,
    SupportsTrash: true,
    SupportsRestoreFromTrash: true,
    SupportsEmptyTrash: true,
  };

  /**
   * Resolve the caller's delegated Google OAuth access token and verified mailbox address.
   * Never reads deployment environment credentials or falls back across users.
   */
  private async resolveGmailAuth(ctx: InboxChannelProviderContext): Promise<GmailResolvedAuth> {
    if (!ctx.ChannelType.IsActive) {
      throw new InboxChannelError(
        `Channel type '${ctx.ChannelType.Name}' is inactive in this deployment.`,
        'Disconnected',
        'Definite',
      );
    }
    if (!ctx.Account.IsActive) {
      throw new InboxChannelError(
        `Inbox account '${ctx.Account.DisplayLabel}' is inactive.`,
        'Disconnected',
        'Definite',
      );
    }
    if (!ctx.Account.UserConnectedAccountID) {
      throw new InboxChannelError(
        `Gmail account '${ctx.Account.DisplayLabel}' is missing a linked UserConnectedAccountID.`,
        'Reauth Required',
        'Definite',
      );
    }

    const tokenResolver = new DefaultUserDelegatedOAuthTokenResolver();
    const token = await tokenResolver.ResolveTokenForCommunicationProvider(
      'Gmail',
      ctx.Principal.ContextUser,
      ctx.Provider,
      { ConnectedAccountID: ctx.Account.UserConnectedAccountID },
    );
    if (!token || !UUIDsEqual(token.ConnectedAccountID, ctx.Account.UserConnectedAccountID)) {
      throw new InboxChannelError(
        `Connected Google account '${ctx.Account.UserConnectedAccountID}' requires re-authentication or does not belong to the caller.`,
        'Reauth Required',
        'Definite',
      );
    }
    const accessToken = token.AccessToken?.trim();
    if (!accessToken) {
      throw new InboxChannelError(
        `Connected Google account '${ctx.Account.UserConnectedAccountID}' returned an empty OAuth access token.`,
        'Reauth Required',
        'Definite',
      );
    }
    const verifiedMailbox = token.ExternalEmail?.trim();
    if (!verifiedMailbox) {
      throw new InboxChannelError(
        `Connected Google account '${ctx.Account.UserConnectedAccountID}' is missing a verified external email identity.`,
        'Reauth Required',
        'Definite',
      );
    }
    return { AccessToken: accessToken, Mailbox: verifiedMailbox };
  }

  private async fetchLabelCatalog(accessToken: string, timeoutMs?: number): Promise<GmailLabelCatalog> {
    const resp = await gmailFetchJson<GmailLabelListResponse>(
      accessToken,
      '/labels',
      'labels.list',
      timeoutMs ? { timeoutMs } : undefined,
    );
    const labels = Array.isArray(resp.labels) ? resp.labels : [];
    const byId = new Map<string, GmailLabelResource>();
    const userByLowerName = new Map<string, GmailLabelResource>();
    const allByLowerName = new Map<string, GmailLabelResource>();
    for (const label of labels) {
      if (!label?.id) continue;
      byId.set(label.id, label);
      const lowerName = (label.name ?? label.id).trim().toLowerCase();
      if (lowerName) {
        allByLowerName.set(lowerName, label);
        if (!isGmailSystemLabel(label, label.id)) {
          userByLowerName.set(lowerName, label);
        }
      }
    }
    return {
      Labels: labels,
      ById: byId,
      UserByLowerName: userByLowerName,
      AllByLowerName: allByLowerName,
    };
  }

  private resolveIncludedLabelIds(
    includedFolders: ReadonlyArray<string>,
    catalog: GmailLabelCatalog,
  ): string[] {
    const out: string[] = [];
    const seen = new Set<string>();
    for (const raw of includedFolders) {
      const trimmed = raw.trim();
      if (!trimmed) continue;
      const upper = trimmed.toUpperCase();
      if (GMAIL_EXCLUDED_SYSTEM_LABELS.has(upper)) {
        continue;
      }
      let resolvedId: string | null = null;
      if (catalog.ById.has(trimmed)) {
        resolvedId = trimmed;
      } else if (catalog.ById.has(upper)) {
        resolvedId = upper;
      } else {
        const byName = catalog.AllByLowerName.get(trimmed.toLowerCase());
        if (byName && !GMAIL_EXCLUDED_SYSTEM_LABELS.has(byName.id.toUpperCase())) {
          resolvedId = byName.id;
        } else if (GMAIL_SYSTEM_LABEL_IDS.has(upper)) {
          resolvedId = upper;
        }
      }
      if (resolvedId && !seen.has(resolvedId)) {
        seen.add(resolvedId);
        out.push(resolvedId);
      }
    }
    return out.length > 0 ? out : ['INBOX'];
  }

  private async ensureUserLabelId(
    accessToken: string,
    catalog: GmailLabelCatalog,
    tagName: string,
  ): Promise<GmailLabelResource> {
    const cleaned = tagName.trim();
    const key = cleaned.toLowerCase();
    const existing = catalog.UserByLowerName.get(key);
    if (existing) {
      return existing;
    }
    const created = await gmailFetchJson<GmailLabelResource>(accessToken, '/labels', 'labels.create', {
      method: 'POST',
      body: {
        name: cleaned,
        labelListVisibility: 'labelShow',
        messageListVisibility: 'show',
      },
    });
    const normalized: GmailLabelResource = {
      id: created.id,
      name: created.name || cleaned,
      type: created.type ?? 'user',
      color: created.color,
    };
    catalog.Labels.push(normalized);
    catalog.ById.set(normalized.id, normalized);
    catalog.UserByLowerName.set(normalized.name.toLowerCase(), normalized);
    catalog.AllByLowerName.set(normalized.name.toLowerCase(), normalized);
    return normalized;
  }

  private async listMessageIdsFull(
    accessToken: string,
    includedLabelIds: ReadonlyArray<string>,
    receivedAfter?: Date,
    initialResume?: { LabelIndex: number; PageToken: string } | null,
    abortSignal?: AbortSignal,
  ): Promise<{
    MessageIds: string[];
    Truncated: boolean;
    RemainingResume: { LabelIndex: number; PageToken: string } | null;
  }> {
    const collected: string[] = [];
    const seen = new Set<string>();
    const afterUnixSec =
      receivedAfter && Number.isFinite(receivedAfter.getTime()) && receivedAfter.getTime() > 0
        ? Math.floor(receivedAfter.getTime() / 1000)
        : null;
    const startLabelIdx =
      initialResume && initialResume.LabelIndex >= 0 && initialResume.LabelIndex < includedLabelIds.length
        ? initialResume.LabelIndex
        : 0;
    let remainingResume: { LabelIndex: number; PageToken: string } | null = null;
    let truncated = false;

    for (let labelIdx = startLabelIdx; labelIdx < includedLabelIds.length; labelIdx++) {
      const labelId = includedLabelIds[labelIdx];
      let pageToken: string | undefined =
        initialResume && labelIdx === startLabelIdx ? initialResume.PageToken : undefined;
      for (let page = 0; page < GMAIL_MAX_SYNC_PAGES; page++) {
        if (abortSignal?.aborted) {
          truncated = true;
          if (pageToken) {
            remainingResume = { LabelIndex: labelIdx, PageToken: pageToken };
          }
          return { MessageIds: collected, Truncated: true, RemainingResume: remainingResume };
        }
        const query = new URLSearchParams({
          labelIds: labelId,
          maxResults: String(GMAIL_SYNC_PAGE_SIZE),
        });
        if (afterUnixSec !== null) {
          query.set('q', `after:${afterUnixSec}`);
        }
        if (pageToken) {
          query.set('pageToken', pageToken);
        }
        const listResp = await gmailFetchJson<GmailMessageListResponse>(
          accessToken,
          `/messages?${query.toString()}`,
          'messages.list',
        );
        for (const stub of listResp.messages ?? []) {
          if (stub?.id && !seen.has(stub.id)) {
            seen.add(stub.id);
            collected.push(stub.id);
          }
        }
        if (!listResp.nextPageToken) {
          pageToken = undefined;
          break;
        }
        pageToken = listResp.nextPageToken;
        if (page === GMAIL_MAX_SYNC_PAGES - 1) {
          // R4-H09: Bounded full-list cap reached with more pages — persist continuation and hold historyId.
          truncated = true;
          remainingResume = { LabelIndex: labelIdx, PageToken: listResp.nextPageToken };
          return { MessageIds: collected, Truncated: true, RemainingResume: remainingResume };
        }
      }
    }
    return { MessageIds: collected, Truncated: truncated, RemainingResume: remainingResume };
  }

  private async listMessageIdsIncremental(
    accessToken: string,
    startHistoryId: string,
    initialPageToken?: string | null,
    abortSignal?: AbortSignal,
  ): Promise<{
    Expired: boolean;
    Truncated: boolean;
    RemainingPageToken: string | null;
    MessageIds: string[];
    ReadStateChangedMessageIds: string[];
    LatestHistoryId: string | null;
  }> {
    const collected: string[] = [];
    const seen = new Set<string>();
    const readChanged: string[] = [];
    const seenReadChanged = new Set<string>();
    let latestHistoryId: string | null = startHistoryId;
    let pageToken: string | undefined = initialPageToken?.trim() || undefined;
    let remainingPageToken: string | null = null;
    let truncated = false;

    for (let page = 0; page < GMAIL_MAX_HISTORY_PAGES; page++) {
      if (abortSignal?.aborted) {
        truncated = true;
        remainingPageToken = pageToken ?? null;
        break;
      }
      const query = new URLSearchParams({ startHistoryId });
      query.append('historyTypes', 'messageAdded');
      query.append('historyTypes', 'labelAdded');
      query.append('historyTypes', 'labelRemoved');
      if (pageToken) {
        query.set('pageToken', pageToken);
      }
      let resp: GmailHistoryListResponse;
      try {
        resp = await gmailFetchJson<GmailHistoryListResponse>(
          accessToken,
          `/history?${query.toString()}`,
          'history.list',
        );
      } catch (err) {
        if (isGmailHttpError(err) && err.StatusCode === 404) {
          return {
            Expired: true,
            Truncated: false,
            RemainingPageToken: null,
            MessageIds: [],
            ReadStateChangedMessageIds: [],
            LatestHistoryId: null,
          };
        }
        throw err;
      }
      latestHistoryId = maxNumericHistoryId(latestHistoryId, resp.historyId);
      for (const record of resp.history ?? []) {
        latestHistoryId = maxNumericHistoryId(latestHistoryId, record.id);
        for (const added of record.messagesAdded ?? []) {
          const id = added.message?.id;
          if (id && !seen.has(id)) {
            seen.add(id);
            collected.push(id);
          }
        }
        for (const labelChange of [...(record.labelsAdded ?? []), ...(record.labelsRemoved ?? [])]) {
          const id = labelChange.message?.id;
          const touchedUnread = Array.isArray(labelChange.labelIds)
            ? labelChange.labelIds.includes('UNREAD')
            : false;
          if (id && touchedUnread && !seenReadChanged.has(id)) {
            seenReadChanged.add(id);
            readChanged.push(id);
          }
        }
      }
      if (!resp.nextPageToken) {
        remainingPageToken = null;
        truncated = false;
        break;
      }
      pageToken = resp.nextPageToken;
      if (page === GMAIL_MAX_HISTORY_PAGES - 1) {
        // R3-H10: Reached page cap with continuation outstanding — never advance committed historyId past unprocessed pages!
        truncated = true;
        remainingPageToken = resp.nextPageToken;
      }
    }

    return {
      Expired: false,
      Truncated: truncated,
      RemainingPageToken: remainingPageToken,
      MessageIds: collected,
      ReadStateChangedMessageIds: readChanged.filter((id) => !seen.has(id)),
      LatestHistoryId: truncated ? startHistoryId : latestHistoryId,
    };
  }

  private async resolveGmailMeetingInvite(
    accessToken: string,
    msgId: string,
    mailbox: string,
    extracted: ReturnType<typeof ExtractGmailMimeContent>,
    envelope?: { SenderEmail?: string | null; SenderName?: string | null; Subject?: string | null },
  ): Promise<InboxMeetingInviteModel | null> {
    const icsOptions = {
      SelfEmail: mailbox,
      SenderEmail: envelope?.SenderEmail,
      SenderName: envelope?.SenderName,
      FallbackSubject: envelope?.Subject,
    };
    for (const rawIcs of extracted.InlineCalendarParts) {
      const parsed = ParseIcsCalendarInvite(rawIcs, icsOptions);
      if (parsed) return parsed;
    }
    for (const calAtt of extracted.CalendarAttachments) {
      try {
        const resp = await gmailFetchJson<GmailAttachmentResponse>(
          accessToken,
          `/messages/${encodeURIComponent(msgId)}/attachments/${encodeURIComponent(calAtt.AttachmentID)}`,
          'messages.attachments.get(ics)',
        );
        if (resp?.data) {
          const parsed = ParseIcsCalendarInvite(DecodeGmailBase64UrlToUtf8(resp.data), icsOptions);
          if (parsed) return parsed;
        }
      } catch (err) {
        LogError(
          `GmailOAuthInboxProvider ICS parse warning for '${msgId}' attachment '${calAtt.AttachmentID}' (non-fatal): ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }
    return null;
  }

  private mapGmailMessageToSyncItem(
    msg: GmailMessageResource,
    mailbox: string,
    catalog: GmailLabelCatalog,
    internalDomains: ReadonlyArray<string>,
    extracted: ReturnType<typeof ExtractGmailMimeContent>,
    meetingInvite: InboxMeetingInviteModel | null,
    knownMirroredProviderIds?: ReadonlySet<string>,
  ): NormalizedSyncItem {
    const headers = msg.payload?.headers ?? [];
    const labelIds = msg.labelIds ?? [];
    const fromRaw = getGmailHeaderValue(headers, 'From') ?? '';
    const parsedFrom = ParseRfc5322Address(fromRaw);
    const senderAddress = parsedFrom?.Address ?? fromRaw.trim();
    const senderName = parsedFrom?.Name ?? (senderAddress || null);

    const recipients: InboxRecipient[] = [];
    for (const r of ParseRfc5322AddressList(getGmailHeaderValue(headers, 'To'))) {
      recipients.push({ Address: r.Address, Name: r.Name ?? undefined, Role: 'To', IsExternal: false });
    }
    for (const r of ParseRfc5322AddressList(getGmailHeaderValue(headers, 'Cc'))) {
      recipients.push({ Address: r.Address, Name: r.Name ?? undefined, Role: 'CC', IsExternal: false });
    }
    for (const r of ParseRfc5322AddressList(getGmailHeaderValue(headers, 'Bcc'))) {
      recipients.push({ Address: r.Address, Name: r.Name ?? undefined, Role: 'BCC', IsExternal: false });
    }
    const classifiedRecipients = ClassifyRecipientsServerSide(recipients, internalDomains);

    const subjectRaw = getGmailHeaderValue(headers, 'Subject');
    const decodedSubject = subjectRaw ? DecodeRfc2047EncodedWords(subjectRaw).trim() : '';
    const subject = decodedSubject || '(No Subject)';

    const internetMessageId = getGmailHeaderValue(headers, 'Message-ID')?.trim() || null;
    const inReplyTo = getGmailHeaderValue(headers, 'In-Reply-To')?.trim() || null;
    const references = ParseEmailReferencesHeader(getGmailHeaderValue(headers, 'References'));
    const dateRaw = getGmailHeaderValue(headers, 'Date');
    const parsedHeaderDate = dateRaw ? new Date(dateRaw) : null;
    const internalMs = msg.internalDate && /^\d+$/.test(msg.internalDate) ? Number(msg.internalDate) : Number.NaN;
    const receivedAt =
      parsedHeaderDate && !Number.isNaN(parsedHeaderDate.getTime())
        ? parsedHeaderDate
        : Number.isFinite(internalMs)
          ? new Date(internalMs)
          : new Date();

    const plainBody = extracted.PlainText || (msg.snippet ?? '');
    const hasSentLabel = labelIds.includes('SENT');
    const isUnreadWithoutSent = !hasSentLabel && labelIds.includes('UNREAD');
    // Unread mail sitting in Gmail without the SENT label (e.g. forged From or website contact form)
    // must remain Inbound and unread rather than being misclassified as Outbound / "You: ".
    const isOutbound =
      hasSentLabel ||
      (!isUnreadWithoutSent && senderAddress.length > 0 && senderAddress.toLowerCase() === mailbox.toLowerCase());
    const isRead = hasSentLabel ? true : !labelIds.includes('UNREAD');
    const isKnownMirrored = Boolean(knownMirroredProviderIds?.has(msg.id));
    const hasSnoozeMirrorLabel =
      isKnownMirrored && labelIds.some((id) => IsSnoozeMirrorFolderName(catalog.ById.get(id)?.name));
    const isArchived = !labelIds.includes('INBOX') && !hasSentLabel && !hasSnoozeMirrorLabel;

    const sourceTags: string[] = [];
    const seenTags = new Set<string>();
    for (const labelId of labelIds) {
      const label = catalog.ById.get(labelId);
      if (isGmailSystemLabel(label, labelId)) {
        continue;
      }
      const displayName = (label?.name ?? labelId).trim();
      if (IsSnoozeMirrorFolderName(displayName)) {
        continue;
      }
      if (displayName && !seenTags.has(displayName.toLowerCase())) {
        seenTags.add(displayName.toLowerCase());
        sourceTags.push(displayName);
      }
    }

    const notificationDedup = ExtractVerifiedNotificationDedupFromHeaders(headers);
    const gmailThreadId = msg.threadId?.trim() || msg.id;
    const trimmedMailbox = mailbox.trim();
    const gmailWebUrl = trimmedMailbox
      ? `https://mail.google.com/mail/?authuser=${encodeURIComponent(trimmedMailbox)}#all/${encodeURIComponent(gmailThreadId)}`
      : `https://mail.google.com/mail/#all/${encodeURIComponent(gmailThreadId)}`;
    const extraMeta: Record<string, unknown> = {
      gmailThreadId,
      gmailMessageId: msg.id,
      webUrl: gmailWebUrl,
    };
    if (meetingInvite) {
      extraMeta['meetingInvite'] = meetingInvite;
    }
    if (notificationDedup) {
      extraMeta['mjNotification'] = notificationDedup;
    }

    return {
      ProviderThreadID: msg.threadId?.trim() || msg.id,
      ProviderMessageID: msg.id,
      InternetMessageID: internetMessageId,
      InReplyTo: inReplyTo,
      References: references.length > 0 ? references : null,
      SourceChannelKind: 'Email',
      Direction: isOutbound ? 'Outbound' : 'Inbound',
      SenderName: senderName,
      SenderAddress: senderAddress || null,
      Recipients: classifiedRecipients,
      Subject: subject,
      BodyPlainText: plainBody,
      BodyHTML: extracted.HtmlBody,
      Attachments: extracted.Attachments.length > 0 ? extracted.Attachments : undefined,
      SentAt: isOutbound ? receivedAt : null,
      ReceivedAt: receivedAt,
      IsRead: isRead,
      HasExplicitReadState: true,
      IsArchived: isArchived,
      OutboundVerified: hasSentLabel,
      ...(sourceTags.length > 0 ? { SourceTags: sourceTags } : {}),
      ...(Object.keys(extraMeta).length > 0 ? { ExtraMetadata: extraMeta } : {}),
      CursorTimestampMs: receivedAt.getTime(),
    };
  }

  public async SyncAccount(
    ctx: InboxChannelProviderContext,
    forceFullSync: boolean,
  ): Promise<InboxChannelSyncResult> {
    const { AccessToken, Mailbox } = await this.resolveGmailAuth(ctx);
    let catalog: GmailLabelCatalog;
    try {
      catalog = await this.fetchLabelCatalog(AccessToken);
    } catch (err) {
      throw toInboxChannelError(err, 'Failed to fetch Gmail labels.');
    }

    const includedFolders = ParseGmailIncludedFolders(ctx.Account.SyncPolicyJSON);
    const includedLabelIds = this.resolveIncludedLabelIds(includedFolders, catalog);
    const includedLabelSet = new Set<string>(includedLabelIds);
    const parsedCursor = parseGmailCursor(ctx.Account.SyncCursorJSON, forceFullSync);
    const lookbackCutoff = ResolveEffectiveSyncReceivedAfter(
      null,
      ctx.Account.SyncPolicyJSON,
      true,
      ctx.MaxSyncLookbackDays,
    );

    let messageIds: string[] = [];
    let readStateChangedIds: string[] = [];
    let latestHistoryId: string | null = parsedCursor.HistoryId;
    let usedIncremental = false;
    let historyTruncated = false;
    let fullListTruncated = false;
    let pendingResume: { StartHistoryId: string; PageToken: string } | null = null;
    let pendingFullListResume: { LabelIndex: number; PageToken: string; AnchorHistoryId: string | null } | null = null;
    let fullListAnchorHistoryId: string | null = null;
    const hasPendingFullList =
      parsedCursor.PendingFullListLabelIndex !== null && Boolean(parsedCursor.PendingFullListPageToken);

    try {
      const effectiveStartHistoryId = parsedCursor.PendingStartHistoryId ?? parsedCursor.HistoryId;
      if (effectiveStartHistoryId && !parsedCursor.RetryFullSync && !hasPendingFullList) {
        const inc = await this.listMessageIdsIncremental(
          AccessToken,
          effectiveStartHistoryId,
          parsedCursor.PendingHistoryPageToken,
          ctx.AbortSignal,
        );
        if (!inc.Expired) {
          usedIncremental = true;
          messageIds = inc.MessageIds;
          readStateChangedIds = inc.ReadStateChangedMessageIds;
          historyTruncated = inc.Truncated;
          if (inc.Truncated) {
            // R3-H10: Keep committed historyId anchored and persist resumable pageToken for next sweep
            latestHistoryId = parsedCursor.HistoryId ?? effectiveStartHistoryId;
            if (inc.RemainingPageToken) {
              pendingResume = {
                StartHistoryId: effectiveStartHistoryId,
                PageToken: inc.RemainingPageToken,
              };
            }
          } else {
            latestHistoryId = maxNumericHistoryId(latestHistoryId, inc.LatestHistoryId);
            pendingResume = null;
          }
        }
      }
      if (!usedIncremental) {
        // R5-H02: Capture users.getProfile().historyId BEFORE page 1 of a full-list sync and carry it
        // across continuation sweeps so draining the oldest messages commits the exact pre-traversal
        // historyId (never an expired oldest-message historyId and never skipping mid-traversal arrivals).
        fullListAnchorHistoryId = hasPendingFullList ? parsedCursor.PendingFullListAnchorHistoryId : null;
        if (!hasPendingFullList) {
          const profileResp = await gmailFetchJson<{ historyId?: string }>(
            AccessToken,
            '/profile',
            'users.getProfile',
          );
          if (typeof profileResp?.historyId === 'string' && /^\d+$/.test(profileResp.historyId.trim())) {
            fullListAnchorHistoryId = profileResp.historyId.trim();
          }
        }
        const full = await this.listMessageIdsFull(
          AccessToken,
          includedLabelIds,
          lookbackCutoff,
          hasPendingFullList
            ? { LabelIndex: parsedCursor.PendingFullListLabelIndex!, PageToken: parsedCursor.PendingFullListPageToken! }
            : null,
          ctx.AbortSignal,
        );
        messageIds = full.MessageIds;
        fullListTruncated = full.Truncated;
        pendingFullListResume = full.RemainingResume
          ? {
              LabelIndex: full.RemainingResume.LabelIndex,
              PageToken: full.RemainingResume.PageToken,
              AnchorHistoryId: fullListAnchorHistoryId,
            }
          : null;
      }
    } catch (err) {
      throw toInboxChannelError(err, 'Failed to list Gmail messages.');
    }

    const internalDomains = ctx.InternalDomains ?? [];
    const knownMirroredProviderIds = await this.loadKnownMirroredProviderIds(ctx);
    const items: NormalizedSyncItem[] = [];

    for (const msgId of messageIds) {
      let fullMsg: GmailMessageResource;
      try {
        fullMsg = await gmailFetchJson<GmailMessageResource>(
          AccessToken,
          `/messages/${encodeURIComponent(msgId)}?format=full`,
          'messages.get',
        );
      } catch (err) {
        if (isGmailHttpError(err) && err.StatusCode === 404) {
          continue;
        }
        throw toInboxChannelError(err, `Failed to fetch Gmail message '${msgId}'.`);
      }

      // R4-H09 / R5-H02: NEVER advance historyId from messages.get detail reads during incremental
      // history.list scans OR whenever a pre-traversal profile anchor / multi-sweep full-list sync is active!
      if (!usedIncremental && !historyTruncated && !fullListTruncated && !fullListAnchorHistoryId && !hasPendingFullList) {
        latestHistoryId = maxNumericHistoryId(latestHistoryId, fullMsg.historyId);
      }
      const msgLabels = fullMsg.labelIds ?? [];
      if (msgLabels.some((id) => GMAIL_EXCLUDED_SYSTEM_LABELS.has(id.toUpperCase()))) {
        continue;
      }
      if (msgLabels.length > 0 && !msgLabels.some((id) => includedLabelSet.has(id))) {
        continue;
      }
      if (!usedIncremental && fullMsg.internalDate) {
        const internalMs = Number.parseInt(fullMsg.internalDate, 10);
        if (Number.isFinite(internalMs) && internalMs < lookbackCutoff.getTime()) {
          continue;
        }
      }

      const extracted = ExtractGmailMimeContent(fullMsg.payload);
      const msgHeaders = fullMsg.payload?.headers ?? [];
      const parsedFromHeader = ParseRfc5322Address(getGmailHeaderValue(msgHeaders, 'From') ?? '');
      const rawSubjectHeader = getGmailHeaderValue(msgHeaders, 'Subject');
      const meetingInvite = await this.resolveGmailMeetingInvite(AccessToken, fullMsg.id, Mailbox, extracted, {
        SenderEmail: parsedFromHeader?.Address ?? null,
        SenderName: parsedFromHeader?.Name ?? null,
        Subject: rawSubjectHeader ? DecodeRfc2047EncodedWords(rawSubjectHeader).trim() : null,
      });
      items.push(
        this.mapGmailMessageToSyncItem(
          fullMsg,
          Mailbox,
          catalog,
          internalDomains,
          extracted,
          meetingInvite,
          knownMirroredProviderIds,
        ),
      );
    }

    items.sort((a, b) => (a.CursorTimestampMs ?? 0) - (b.CursorTimestampMs ?? 0));

    const persisted = await PersistNormalizedSyncItems({ ...ctx, ChannelDriver: this }, items, 'GmailOAuthInboxProvider.SyncAccount');

    let readStateReconcileFailed = false;
    let reconcileErrorMessage: string | undefined;
    let reconcileErrorHealth: MJInboxAccountEntity['HealthStatus'] | undefined;
    let reconcileRetryAfterSeconds: number | undefined;
    if (readStateChangedIds.length > 0 && !ctx.AbortSignal?.aborted) {
      const readUpdates: InboxMessageReadStateUpdate[] = [];
      let stopReconcileBatches = false;
      for (let i = 0; i < readStateChangedIds.length; i += GMAIL_READ_RECONCILE_CONCURRENCY) {
        if (ctx.AbortSignal?.aborted || stopReconcileBatches) {
          break;
        }
        const batch = readStateChangedIds.slice(i, i + GMAIL_READ_RECONCILE_CONCURRENCY);
        const batchResults = await Promise.all(
          batch.map(async (msgId) => {
            try {
              const minimal = await gmailFetchJson<GmailMessageResource>(
                AccessToken,
                `/messages/${encodeURIComponent(msgId)}?format=minimal`,
                'messages.get(minimal)',
              );
              return { Ok: true as const, MsgId: msgId, Minimal: minimal };
            } catch (err) {
              if (isGmailHttpError(err) && err.StatusCode === 404) {
                return { Ok: true as const, MsgId: msgId, Minimal: null };
              }
              const channelErr = toInboxChannelError(err, 'Gmail read-state reconcile failed');
              LogError(
                `GmailOAuthInboxProvider read-state reconcile warning for '${msgId}' (cursor held for retry): ${channelErr.message}`,
              );
              return { Ok: false as const, MsgId: msgId, Minimal: null, ChannelErr: channelErr };
            }
          }),
        );
        for (const item of batchResults) {
          if (!item.Ok) {
            readStateReconcileFailed = true;
            const channelErr = item.ChannelErr;
            if (!reconcileErrorMessage) {
              reconcileErrorMessage = channelErr.message;
            }
            if (channelErr.RetryAfterSeconds !== undefined) {
              reconcileRetryAfterSeconds =
                reconcileRetryAfterSeconds === undefined
                  ? channelErr.RetryAfterSeconds
                  : Math.max(reconcileRetryAfterSeconds, channelErr.RetryAfterSeconds);
            }
            // R2-M07: Preserve Reauth Required / Throttled status and stop further batches immediately.
            if (channelErr.HealthStatus === 'Reauth Required' || channelErr.HealthStatus === 'Throttled') {
              if (reconcileErrorHealth !== 'Reauth Required') {
                reconcileErrorHealth = channelErr.HealthStatus;
              }
              stopReconcileBatches = true;
            } else if (!reconcileErrorHealth) {
              reconcileErrorHealth = channelErr.HealthStatus;
            }
            continue;
          }
          if (!item.Minimal) continue;
          // R4-H09: Minimal read-state lookups belong strictly to incremental history scans — never advance historyId from detail reads.
          const labels = item.Minimal.labelIds ?? [];
          if (labels.some((id) => GMAIL_EXCLUDED_SYSTEM_LABELS.has(id.toUpperCase()))) {
            continue;
          }
          const isRead = labels.includes('SENT') ? true : !labels.includes('UNREAD');
          readUpdates.push({ ProviderMessageID: item.MsgId, IsRead: isRead });
        }
      }
      if (readUpdates.length > 0 && !ctx.AbortSignal?.aborted) {
        const readPersistOutcome = await ReconcileExistingMessagesReadState(ctx, readUpdates);
        if (readPersistOutcome.FailedCount > 0) {
          // R4-H09: Hold historyId cursor whenever required read-state persistence fails!
          readStateReconcileFailed = true;
          if (!reconcileErrorMessage) {
            reconcileErrorMessage =
              readPersistOutcome.ErrorMessage ??
              `Failed to persist ${readPersistOutcome.FailedCount} Gmail read-state update(s).`;
          }
        }
      }
    }

    const combinedRetryAfter =
      persisted.RetryAfterSeconds !== undefined && reconcileRetryAfterSeconds !== undefined
        ? Math.max(persisted.RetryAfterSeconds, reconcileRetryAfterSeconds)
        : (persisted.RetryAfterSeconds ?? reconcileRetryAfterSeconds);
    const combinedErrorHealth =
      persisted.ErrorHealthStatus === 'Reauth Required' || reconcileErrorHealth === 'Reauth Required'
        ? 'Reauth Required'
        : persisted.ErrorHealthStatus === 'Throttled' || reconcileErrorHealth === 'Throttled'
          ? 'Throttled'
          : (persisted.ErrorHealthStatus ?? reconcileErrorHealth);
    const combinedErrorMessage =
      persisted.ErrorMessage && reconcileErrorMessage
        ? `${persisted.ErrorMessage} | ${reconcileErrorMessage}`
        : (persisted.ErrorMessage ?? reconcileErrorMessage);
    const hasFailure = Boolean(combinedErrorMessage || readStateReconcileFailed || ctx.AbortSignal?.aborted);
    const completedHistoryId = !usedIncremental
      ? fullListAnchorHistoryId ?? (hasPendingFullList ? parsedCursor.HistoryId : latestHistoryId)
      : latestHistoryId;
    const historyToPersist =
      hasFailure || historyTruncated || fullListTruncated ? parsedCursor.HistoryId : completedHistoryId;
    const resumeToPersist = hasFailure
      ? parsedCursor.PendingStartHistoryId && parsedCursor.PendingHistoryPageToken
        ? { StartHistoryId: parsedCursor.PendingStartHistoryId, PageToken: parsedCursor.PendingHistoryPageToken }
        : null
      : pendingResume;
    const fullListResumeToPersist = hasFailure
      ? parsedCursor.PendingFullListLabelIndex !== null && parsedCursor.PendingFullListPageToken
        ? {
            LabelIndex: parsedCursor.PendingFullListLabelIndex,
            PageToken: parsedCursor.PendingFullListPageToken,
            AnchorHistoryId: parsedCursor.PendingFullListAnchorHistoryId ?? fullListAnchorHistoryId,
          }
        : null
      : pendingFullListResume;
    return {
      ...persisted,
      ...(combinedErrorMessage ? { ErrorMessage: combinedErrorMessage } : {}),
      ...(combinedErrorHealth ? { ErrorHealthStatus: combinedErrorHealth } : {}),
      ...(combinedRetryAfter !== undefined ? { RetryAfterSeconds: combinedRetryAfter } : {}),
      NextCursorJSON: mergeHistoryIdIntoCursorJson(
        persisted.NextCursorJSON,
        historyToPersist,
        resumeToPersist,
        fullListResumeToPersist,
      ),
    };
  }

  private async resolveReplyThreadingHeaders(
    ctx: InboxChannelProviderContext,
    accessToken: string,
    replyToProviderMessageId: string | null | undefined,
  ): Promise<{ InReplyTo: string | null; References: string | null }> {
    const trimmed = replyToProviderMessageId?.trim();
    if (!trimmed || IsPlaceholderProviderMessageId(trimmed)) {
      return { InReplyTo: null, References: null };
    }

    try {
      const rv = RunView.FromMetadataProvider(ctx.Provider);
      const res = await rv.RunView<{ MetadataJSON?: string | null }>(
        {
          EntityName: 'MJ: Inbox Messages',
          Fields: ['MetadataJSON'],
          ExtraFilter: `AccountID = '${EscapeSQLString(ctx.Account.ID)}' AND ProviderMessageID = '${EscapeSQLString(trimmed)}'`,
          MaxRows: 1,
          ResultType: 'simple',
        },
        ctx.Principal.ContextUser,
      );
      const rawMeta = res.Success ? res.Results[0]?.MetadataJSON : null;
      if (rawMeta && rawMeta.trim()) {
        const parsed: unknown = JSON.parse(rawMeta);
        if (
          parsed &&
          typeof parsed === 'object' &&
          typeof (parsed as { internetMessageId?: unknown }).internetMessageId === 'string'
        ) {
          const msgId = (parsed as { internetMessageId: string }).internetMessageId.trim();
          if (msgId) {
            return { InReplyTo: msgId, References: msgId };
          }
        }
      }
    } catch {
      // Fall through to Gmail metadata lookup.
    }

    try {
      const meta = await gmailFetchJson<GmailMessageResource>(
        accessToken,
        `/messages/${encodeURIComponent(trimmed)}?format=metadata&metadataHeaders=Message-ID&metadataHeaders=References`,
        'messages.get(metadata)',
      );
      const msgId = getGmailHeaderValue(meta.payload?.headers, 'Message-ID')?.trim() || null;
      const existingRefs = getGmailHeaderValue(meta.payload?.headers, 'References')?.trim() || null;
      if (!msgId) {
        return { InReplyTo: null, References: existingRefs };
      }
      const references = existingRefs
        ? existingRefs.includes(msgId)
          ? existingRefs
          : `${existingRefs} ${msgId}`
        : msgId;
      return { InReplyTo: msgId, References: references };
    } catch {
      return { InReplyTo: null, References: null };
    }
  }

  public async DispatchMessage(
    ctx: InboxChannelProviderContext,
    input: InboxDispatchInput,
  ): Promise<InboxDispatchReceipt> {
    const { AccessToken, Mailbox } = await this.resolveGmailAuth(ctx);

    const toRecipients = input.Recipients.filter((r) => !r.Role || r.Role === 'To');
    const ccRecipients = input.Recipients.filter((r) => r.Role === 'CC');
    const bccRecipients = input.Recipients.filter((r) => r.Role === 'BCC');
    if (toRecipients.length === 0 && ccRecipients.length === 0 && bccRecipients.length === 0) {
      throw new InboxChannelError(
        'Cannot dispatch Gmail message with zero recipients.',
        'Healthy',
        'Definite',
      );
    }

    const threading = await this.resolveReplyThreadingHeaders(
      ctx,
      AccessToken,
      input.ReplyToProviderMessageID,
    );
    const sourceSyncOptions = ParseAccountSourceSyncOptions(ctx.Account.SyncPolicyJSON);
    const shouldStampCorrelation = sourceSyncOptions.WriteCorrelationIdToSource;

    const normalizedPlain = NormalizePlainTextBody(input.BodyPlainText ?? '');
    const resolvedBodyHtml = input.BodyHTML?.trim()
      ? NormalizeOutboundInboxHtml(input.BodyHTML)
      : HasInboxRichFormattingOrLineBreaks(normalizedPlain)
        ? RenderInboxMarkdownToSafeHtml(normalizedPlain) || null
        : null;

    const { RawMessage, InternetMessageID } = BuildGmailRfc2822Message({
      From: Mailbox,
      To: toRecipients,
      CC: ccRecipients,
      BCC: bccRecipients,
      Subject: input.Subject,
      BodyPlainText: normalizedPlain,
      BodyHTML: resolvedBodyHtml,
      InReplyTo: threading.InReplyTo,
      References: threading.References,
      CorrelationThreadID: shouldStampCorrelation ? input.CorrelationThreadID : null,
      CorrelationMessageID: shouldStampCorrelation ? input.CorrelationMessageID : null,
      ...(input.ExtraHeaders ? { ExtraHeaders: input.ExtraHeaders } : {}),
      Attachments: input.Attachments,
    });

    const rawBase64Url = EncodeBufferToGmailBase64Url(Buffer.from(RawMessage, 'utf8'));
    const rawThreadId = input.ThreadProviderID?.trim();
    const baseThreadId = StripEmailThreadBranchSuffix(rawThreadId);
    const threadId = baseThreadId && !IsPlaceholderProviderMessageId(baseThreadId) ? baseThreadId : undefined;

    let sent: GmailSendResponse;
    try {
      sent = await gmailFetchJson<GmailSendResponse>(AccessToken, '/messages/send', 'messages.send', {
        method: 'POST',
        body: {
          raw: rawBase64Url,
          ...(threadId ? { threadId } : {}),
        },
      });
    } catch (err) {
      throw toInboxChannelError(err, 'Failed to send Gmail message.');
    }

    if (!sent?.id) {
      throw new InboxChannelError(
        'Gmail messages.send returned a response without a message id.',
        'Disconnected',
        'Unknown',
      );
    }

    return {
      ProviderMessageID: sent.id,
      ProviderThreadID: PreserveEmailBranchThreadIdOnReceipt(
        input.ThreadProviderID,
        sent.threadId,
        threadId || sent.id,
      ),
      InternetMessageID,
      SentAt: new Date().toISOString(),
    };
  }

  private async lookupPersistedAttachmentMetadata(
    ctx: InboxChannelProviderContext,
    providerMessageId: string,
    attachmentId: string,
  ): Promise<PersistedInboxAttachmentMetadata | null> {
    try {
      const rv = RunView.FromMetadataProvider(ctx.Provider);
      const res = await rv.RunView<{ AttachmentsJSON?: string | null }>(
        {
          EntityName: 'MJ: Inbox Messages',
          Fields: ['AttachmentsJSON'],
          ExtraFilter: `AccountID = '${EscapeSQLString(ctx.Account.ID)}' AND ProviderMessageID = '${EscapeSQLString(providerMessageId)}'`,
          MaxRows: 1,
          ResultType: 'simple',
        },
        ctx.Principal.ContextUser,
      );
      const rawJson = res.Success ? res.Results[0]?.AttachmentsJSON : null;
      if (!rawJson || !rawJson.trim()) {
        return null;
      }
      const parsed: unknown = JSON.parse(rawJson);
      if (!Array.isArray(parsed)) {
        return null;
      }
      const match = parsed.find((item): item is PersistedInboxAttachmentMetadata => {
        if (!item || typeof item !== 'object') {
          return false;
        }
        // Gmail attachment IDs are opaque case-sensitive base64url tokens, not UUIDs.
        const candidate = (item as Partial<PersistedInboxAttachmentMetadata>).ID;
        return typeof candidate === 'string' && candidate === attachmentId;
      });
      return match ?? null;
    } catch {
      return null;
    }
  }

  public override async GetAttachmentContent(
    ctx: InboxChannelProviderContext,
    input: { ProviderMessageID: string; AttachmentID: string },
  ): Promise<InboxAttachmentContentResult> {
    let auth: GmailResolvedAuth;
    try {
      auth = await this.resolveGmailAuth(ctx);
    } catch (err) {
      return {
        Success: false,
        ErrorMessage: err instanceof Error ? err.message : String(err),
      };
    }

    try {
      const payload = await gmailFetchJson<GmailAttachmentResponse>(
        auth.AccessToken,
        `/messages/${encodeURIComponent(input.ProviderMessageID)}/attachments/${encodeURIComponent(input.AttachmentID)}`,
        'messages.attachments.get',
      );
      if (!payload?.data) {
        return {
          Success: false,
          ErrorMessage: 'Gmail attachment response does not contain downloadable bytes.',
        };
      }
      const base64Content = ConvertGmailBase64UrlToBase64(payload.data);
      const stored = await this.lookupPersistedAttachmentMetadata(
        ctx,
        input.ProviderMessageID,
        input.AttachmentID,
      );
      const byteLength =
        typeof payload.size === 'number' && payload.size >= 0
          ? payload.size
          : Buffer.from(base64Content, 'base64').byteLength;
      return {
        Success: true,
        Name: stored?.FileName || 'attachment',
        ContentType: stored?.ContentType || 'application/octet-stream',
        Base64Content: base64Content,
        SizeBytes: byteLength,
      };
    } catch (err) {
      return {
        Success: false,
        ErrorMessage: err instanceof Error ? err.message : String(err),
      };
    }
  }

  public override async GetAttachmentThumbnail(
    ctx: InboxChannelProviderContext,
    input: {
      ProviderMessageID: string;
      AttachmentID: string;
      Attachment?: { FileName?: string; ContentType?: string; SizeBytes?: number };
      MetadataJSON?: string | null;
    },
  ): Promise<InboxAttachmentContentResult> {
    const att = input.Attachment;
    const fallbackName = att?.FileName || 'attachment';
    const resolvedMime = InferAttachmentMimeType(fallbackName, att?.ContentType);
    if (!IsSafeAttachmentThumbnailMime(resolvedMime)) {
      return { Success: false, ErrorMessage: 'Thumbnail preview is not available for this Gmail attachment type.' };
    }
    if (typeof att?.SizeBytes === 'number' && att.SizeBytes > MAX_ATTACHMENT_THUMBNAIL_BYTES) {
      return { Success: false, ErrorMessage: 'Gmail image attachment exceeds thumbnail size limit.' };
    }
    const content = await this.GetAttachmentContent(ctx, input);
    if (!content.Success || !content.Base64Content) {
      return { Success: false, ErrorMessage: content.ErrorMessage || 'Failed to load Gmail image thumbnail.' };
    }
    const decodedBuf = Buffer.from(content.Base64Content, 'base64');
    if (decodedBuf.byteLength === 0 || decodedBuf.byteLength > MAX_ATTACHMENT_THUMBNAIL_BYTES) {
      return { Success: false, ErrorMessage: 'Gmail image attachment exceeds thumbnail size limit.' };
    }
    const sniffedMime = SniffSafeRasterImageMime(decodedBuf);
    if (!sniffedMime || !IsSafeAttachmentThumbnailMime(sniffedMime)) {
      return { Success: false, ErrorMessage: 'Gmail attachment bytes are not a valid safe raster image.' };
    }
    return {
      Success: true,
      Name: content.Name || fallbackName,
      ContentType: sniffedMime,
      Base64Content: content.Base64Content,
      SizeBytes: decodedBuf.byteLength,
    };
  }

  public override async ResolveInlineAttachmentByContentID(
    ctx: InboxChannelProviderContext,
    input: { ProviderMessageID: string; ContentID: string },
  ): Promise<InboxAttachmentContentResult> {
    const targetCid = normalizeGmailContentId(input.ContentID);
    if (!targetCid) {
      return { Success: false, ErrorMessage: 'ContentID is required.' };
    }
    let auth: GmailResolvedAuth;
    try {
      auth = await this.resolveGmailAuth(ctx);
    } catch (err) {
      return {
        Success: false,
        ErrorMessage: err instanceof Error ? err.message : String(err),
      };
    }
    try {
      const msg = await gmailFetchJson<GmailMessageResource>(
        auth.AccessToken,
        `/messages/${encodeURIComponent(input.ProviderMessageID)}?format=full`,
        'messages.get',
      );
      const findMatchingPart = (part: GmailMessagePart | undefined): GmailMessagePart | null => {
        if (!part) return null;
        const cid = normalizeGmailContentId(getGmailHeaderValue(part.headers, 'Content-ID'));
        const hasPayload = Boolean(part.body?.data || part.body?.attachmentId);
        if (cid && cid === targetCid && hasPayload) {
          return part;
        }
        if (Array.isArray(part.parts)) {
          for (const child of part.parts) {
            const hit = findMatchingPart(child);
            if (hit) return hit;
          }
        }
        return null;
      };
      const matchedPart = findMatchingPart(msg?.payload);
      if (!matchedPart) {
        return { Success: false, ErrorMessage: `Inline attachment '${targetCid}' not found on message.` };
      }
      const mimeType = (matchedPart.mimeType ?? '').toLowerCase().trim() || 'application/octet-stream';
      const fileName = matchedPart.filename?.trim()
        ? DecodeRfc2047EncodedWords(matchedPart.filename.trim())
        : targetCid;
      if (matchedPart.body?.data) {
        const base64Content = ConvertGmailBase64UrlToBase64(matchedPart.body.data);
        return {
          Success: true,
          Name: fileName,
          ContentType: mimeType,
          Base64Content: base64Content,
          SizeBytes:
            typeof matchedPart.body.size === 'number' && matchedPart.body.size >= 0
              ? matchedPart.body.size
              : Buffer.from(base64Content, 'base64').byteLength,
        };
      }
      if (matchedPart.body?.attachmentId) {
        const fetched = await this.GetAttachmentContent(ctx, {
          ProviderMessageID: input.ProviderMessageID,
          AttachmentID: matchedPart.body.attachmentId,
        });
        return fetched.Success
          ? {
              ...fetched,
              Name: fetched.Name && fetched.Name !== 'attachment' ? fetched.Name : fileName,
              ContentType:
                fetched.ContentType && fetched.ContentType !== 'application/octet-stream'
                  ? fetched.ContentType
                  : mimeType,
            }
          : fetched;
      }
      return { Success: false, ErrorMessage: 'Inline attachment part contains no bytes.' };
    } catch (err) {
      return {
        Success: false,
        ErrorMessage: err instanceof Error ? err.message : String(err),
      };
    }
  }

  public override async ListAccountFolders(
    ctx: InboxChannelProviderContext,
  ): Promise<InboxAccountFolderInfo[]> {
    const { AccessToken } = await this.resolveGmailAuth(ctx);
    let catalog: GmailLabelCatalog;
    try {
      catalog = await this.fetchLabelCatalog(AccessToken);
    } catch (err) {
      throw toInboxChannelError(err, 'Failed to list Gmail labels.');
    }

    const folders: InboxAccountFolderInfo[] = [];
    for (const label of catalog.Labels) {
      if (!label?.id) continue;
      const upperId = label.id.toUpperCase();
      if (GMAIL_EXCLUDED_SYSTEM_LABELS.has(upperId)) {
        continue;
      }
      const isSystem = isGmailSystemLabel(label, label.id);
      const displayName = isSystem
        ? (GMAIL_SYSTEM_LABEL_DISPLAY_NAMES[upperId] ?? label.name ?? label.id)
        : (label.name || label.id);
      folders.push({
        ID: label.id,
        Name: label.name || label.id,
        DisplayName: displayName,
        UnreadCount: typeof label.messagesUnread === 'number' ? label.messagesUnread : undefined,
        MessageCount: typeof label.messagesTotal === 'number' ? label.messagesTotal : undefined,
        IsSystemFolder: isSystem,
        SystemFolderType: isSystem ? upperId : undefined,
      });
    }
    return sortGmailFolders(folders);
  }

  public override async GetSourceTags(
    ctx: InboxChannelProviderContext,
    input: InboxGetSourceTagsInput,
  ): Promise<InboxGetSourceTagsResult> {
    const msgId = input.ProviderMessageID?.trim();
    if (!msgId || IsPlaceholderProviderMessageId(msgId)) {
      return { Success: true, Tags: [] };
    }

    try {
      const { AccessToken } = await this.resolveGmailAuth(ctx);
      const [catalog, message] = await Promise.all([
        this.fetchLabelCatalog(AccessToken),
        gmailFetchJson<GmailMessageResource>(
          AccessToken,
          `/messages/${encodeURIComponent(msgId)}?format=minimal`,
          'messages.get(minimal)',
        ),
      ]);
      const tags: InboxSourceTag[] = [];
      const seen = new Set<string>();
      for (const labelId of message.labelIds ?? []) {
        const label = catalog.ById.get(labelId);
        if (isGmailSystemLabel(label, labelId)) {
          continue;
        }
        const name = (label?.name ?? labelId).trim();
        if (!name || IsSnoozeMirrorFolderName(name) || seen.has(name.toLowerCase())) {
          continue;
        }
        seen.add(name.toLowerCase());
        tags.push({
          Name: name,
          SourceID: labelId,
          Color: label?.color?.backgroundColor,
        });
      }
      return { Success: true, Tags: tags };
    } catch (err) {
      return {
        Success: false,
        Tags: [],
        ErrorMessage: err instanceof Error ? err.message : String(err),
      };
    }
  }

  public override async SetSourceTags(
    ctx: InboxChannelProviderContext,
    input: InboxSetSourceTagsInput,
  ): Promise<InboxSetSourceTagsResult> {
    const realIds = input.ProviderMessageIDs.map((id) => id.trim()).filter(
      (id) => id.length > 0 && !IsPlaceholderProviderMessageId(id),
    );
    if (realIds.length === 0) {
      return { Success: true, PropagatedToSource: false, UpdatedCount: 0, AppliedTags: [] };
    }

    let auth: GmailResolvedAuth;
    let catalog: GmailLabelCatalog;
    try {
      auth = await this.resolveGmailAuth(ctx);
      catalog = await this.fetchLabelCatalog(auth.AccessToken);
    } catch (err) {
      return {
        Success: false,
        PropagatedToSource: false,
        UpdatedCount: 0,
        AppliedTags: [],
        ErrorMessage: err instanceof Error ? err.message : String(err),
      };
    }

    let updatedCount = 0;
    let lastAppliedTags: string[] = [];
    const errors: string[] = [];

    for (const msgId of realIds) {
      try {
        const current = await gmailFetchJson<GmailMessageResource>(
          auth.AccessToken,
          `/messages/${encodeURIComponent(msgId)}?format=minimal`,
          'messages.get(minimal)',
        );
        const currentLabelIds = current.labelIds ?? [];
        const currentUserLabels: Array<{ Id: string; Name: string }> = [];
        for (const labelId of currentLabelIds) {
          const label = catalog.ById.get(labelId);
          if (isGmailSystemLabel(label, labelId)) {
            continue;
          }
          const labelName = (label?.name ?? labelId).trim();
          // Preserve MJ's reserved snooze-mirror label across ordinary tag mutations (M2).
          if (IsSnoozeMirrorFolderName(labelName)) {
            continue;
          }
          currentUserLabels.push({
            Id: labelId,
            Name: labelName,
          });
        }

        const sanitizedInputTags = input.Tags.filter((tag) => !IsSnoozeMirrorFolderName(tag));
        const existingTagNames = currentUserLabels.map((l) => l.Name);
        const targetTagNames = ComputeMergedSourceTags(existingTagNames, sanitizedInputTags, input.Mode);
        const targetLabelIds = new Set<string>();
        for (const tagName of targetTagNames) {
          const ensured = await this.ensureUserLabelId(auth.AccessToken, catalog, tagName);
          targetLabelIds.add(ensured.id);
        }

        const currentUserIdSet = new Set<string>(currentUserLabels.map((l) => l.Id));
        const addLabelIds = [...targetLabelIds].filter((id) => !currentUserIdSet.has(id));
        const removeLabelIds = currentUserLabels
          .map((l) => l.Id)
          .filter((id) => !targetLabelIds.has(id));

        if (addLabelIds.length > 0 || removeLabelIds.length > 0) {
          const modifyBody: { addLabelIds?: string[]; removeLabelIds?: string[] } = {};
          if (addLabelIds.length > 0) modifyBody.addLabelIds = addLabelIds;
          if (removeLabelIds.length > 0) modifyBody.removeLabelIds = removeLabelIds;
          await gmailFetchJson<GmailMessageResource>(
            auth.AccessToken,
            `/messages/${encodeURIComponent(msgId)}/modify`,
            'messages.modify',
            { method: 'POST', body: modifyBody },
          );
        }
        updatedCount++;
        lastAppliedTags = targetTagNames;
      } catch (err) {
        errors.push(err instanceof Error ? err.message : String(err));
      }
    }

    return {
      Success: errors.length === 0,
      PropagatedToSource: updatedCount > 0,
      UpdatedCount: updatedCount,
      AppliedTags: lastAppliedTags,
      ...(errors.length > 0 ? { ErrorMessage: errors.join('; ') } : {}),
    };
  }

  public override async ApplyAction(
    ctx: InboxChannelProviderContext,
    input: InboxChannelActionInput,
  ): Promise<InboxChannelActionResult> {
    const realIds = input.ProviderMessageIDs.map((id) => id.trim()).filter(
      (id) => id.length > 0 && !IsPlaceholderProviderMessageId(id),
    );
    const mirrorTargets = (input.SnoozeMirrorTargets ?? []).filter(
      (t) => t.ProviderMessageID.trim().length > 0 && !IsPlaceholderProviderMessageId(t.ProviderMessageID),
    );
    if (input.Action === 'Snooze') {
      if (!input.MirrorSnoozeFolder || mirrorTargets.length === 0) {
        return { Success: true, PropagatedToSource: false, UpdatedCount: 0 };
      }
      return this.applyGmailSnoozeMirror(ctx, mirrorTargets);
    }
    if (realIds.length === 0 && mirrorTargets.length === 0) {
      return { Success: true, PropagatedToSource: false, UpdatedCount: 0 };
    }

    let auth: GmailResolvedAuth;
    try {
      auth = await this.resolveGmailAuth(ctx);
    } catch (err) {
      return {
        Success: false,
        PropagatedToSource: false,
        UpdatedCount: 0,
        ErrorMessage: err instanceof Error ? err.message : String(err),
      };
    }

    const activeMirrorTargets =
      (input.Action === 'Reopen' || input.Action === 'Archive') && input.MirrorSnoozeFolder !== false
        ? mirrorTargets.filter((t) => Boolean(t.ExistingMirror))
        : [];
    const mirroredMsgIdSet = new Set<string>();
    const snoozeMirrorOutcomes: InboxSnoozeMirrorOutcome[] = [];
    let updatedCount = 0;
    const errors: string[] = [];

    if (activeMirrorTargets.length > 0) {
      const restoreRes = await RestoreGmailMirroredSnoozedMessages({
        Targets: activeMirrorTargets,
        ArchiveInsteadOfInbox: input.Action === 'Archive',
        GetMessageLabels: (providerMsgId) => this.probeGmailMessageLabels(auth.AccessToken, providerMsgId),
        FindSnoozeLabelId: async () => {
          const catalog = await this.fetchLabelCatalog(auth.AccessToken, SNOOZE_MIRROR_HTTP_TIMEOUT_MS);
          return catalog.Labels.find((l) => IsSnoozeMirrorFolderName(l.name))?.id ?? null;
        },
        ModifyMessage: async (providerMsgId, body) => {
          await gmailFetchJson<GmailMessageResource>(
            auth.AccessToken,
            `/messages/${encodeURIComponent(providerMsgId)}/modify`,
            `messages.modify(${input.Action}:snoozeMirror)`,
            { method: 'POST', body, timeoutMs: SNOOZE_MIRROR_HTTP_TIMEOUT_MS },
          );
        },
      });
      updatedCount += restoreRes.UpdatedCount;
      snoozeMirrorOutcomes.push(...restoreRes.Outcomes);
      if (restoreRes.ErrorMessage) {
        errors.push(restoreRes.ErrorMessage);
      }
      for (const t of activeMirrorTargets) {
        mirroredMsgIdSet.add(t.ProviderMessageID.trim());
        if (t.ExistingMirror?.MirroredMessageID) {
          mirroredMsgIdSet.add(t.ExistingMirror.MirroredMessageID.trim());
        }
      }
    }

    // On unsnooze/wake (IsUnsnoozeOnly), operate EXCLUSIVELY on recorded mirror targets so unmirrored
    // or outbound SENT messages never gain INBOX (H1).
    if (input.Action === 'Reopen' && input.IsUnsnoozeOnly) {
      return {
        Success: errors.length === 0,
        PropagatedToSource: updatedCount > 0,
        UpdatedCount: updatedCount,
        ...(snoozeMirrorOutcomes.length > 0 ? { SnoozeMirrorOutcomes: snoozeMirrorOutcomes } : {}),
        ...(errors.length > 0 ? { ErrorMessage: errors.join('; ') } : {}),
      };
    }

    const outboundProviderIds = new Set<string>(
      mirrorTargets.filter((t) => t.Direction === 'Outbound').map((t) => t.ProviderMessageID.trim()),
    );
    const remainingIds = realIds.filter((id) => {
      if (mirroredMsgIdSet.has(id)) return false;
      if ((input.Action === 'Archive' || input.Action === 'Reopen') && outboundProviderIds.has(id)) {
        return false;
      }
      return true;
    });
    let modifyBody: { addLabelIds?: string[]; removeLabelIds?: string[] } | null = null;
    switch (input.Action) {
      case 'MarkRead':
        modifyBody = { removeLabelIds: ['UNREAD'] };
        break;
      case 'MarkUnread':
        modifyBody = { addLabelIds: ['UNREAD'] };
        break;
      case 'Archive':
        modifyBody = { removeLabelIds: ['INBOX'] };
        break;
      case 'Reopen':
        modifyBody = { addLabelIds: ['INBOX'] };
        break;
      case 'Star':
        modifyBody = { addLabelIds: ['STARRED'] };
        break;
      case 'Unstar':
        modifyBody = { removeLabelIds: ['STARRED'] };
        break;
      case 'Delete':
      case 'Restore':
      case 'PermanentDelete': {
        for (const msgId of remainingIds) {
          try {
            if (input.Action === 'Delete') {
              await gmailFetchJson<GmailMessageResource>(
                auth.AccessToken,
                `/messages/${encodeURIComponent(msgId)}/trash`,
                'messages.trash',
                { method: 'POST' },
              );
            } else if (input.Action === 'Restore') {
              await gmailFetchJson<GmailMessageResource>(
                auth.AccessToken,
                `/messages/${encodeURIComponent(msgId)}/untrash`,
                'messages.untrash',
                { method: 'POST' },
              );
              await gmailFetchJson<GmailMessageResource>(
                auth.AccessToken,
                `/messages/${encodeURIComponent(msgId)}/modify`,
                'messages.modify(Restore:INBOX)',
                { method: 'POST', body: { addLabelIds: ['INBOX'] } },
              );
            } else {
              try {
                await gmailFetchJson<void>(
                  auth.AccessToken,
                  `/messages/${encodeURIComponent(msgId)}`,
                  'messages.delete',
                  { method: 'DELETE' },
                );
              } catch (delErr) {
                if (isGmailHttpError(delErr) && delErr.StatusCode === 404) {
                  // Already deleted in Gmail
                } else if (isGmailHttpError(delErr) && delErr.StatusCode === 403) {
                  throw new Error(
                    "Gmail permanent deletion requires the 'https://mail.google.com/' OAuth scope. Reconnect Google with full Gmail access to permanently delete messages.",
                  );
                } else {
                  throw delErr;
                }
              }
            }
            updatedCount++;
          } catch (err) {
            const message = err instanceof Error ? err.message : String(err);
            LogError(`GmailOAuthInboxProvider.ApplyAction(${input.Action}) failed for '${msgId}': ${message}`);
            errors.push(message);
          }
        }
        return {
          Success: errors.length === 0,
          PropagatedToSource: updatedCount > 0,
          UpdatedCount: updatedCount,
          ...(snoozeMirrorOutcomes.length > 0 ? { SnoozeMirrorOutcomes: snoozeMirrorOutcomes } : {}),
          ...(errors.length > 0 ? { ErrorMessage: errors.join('; ') } : {}),
        };
      }
      default:
        return {
          Success: errors.length === 0,
          PropagatedToSource: updatedCount > 0,
          UpdatedCount: updatedCount,
          ...(snoozeMirrorOutcomes.length > 0 ? { SnoozeMirrorOutcomes: snoozeMirrorOutcomes } : {}),
          ...(errors.length > 0 ? { ErrorMessage: errors.join('; ') } : {}),
        };
    }

    for (const msgId of remainingIds) {
      try {
        await gmailFetchJson<GmailMessageResource>(
          auth.AccessToken,
          `/messages/${encodeURIComponent(msgId)}/modify`,
          `messages.modify(${input.Action})`,
          { method: 'POST', body: modifyBody },
        );
        updatedCount++;
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        LogError(`GmailOAuthInboxProvider.ApplyAction(${input.Action}) failed for '${msgId}': ${message}`);
        errors.push(message);
      }
    }

    return {
      Success: errors.length === 0,
      PropagatedToSource: updatedCount > 0,
      UpdatedCount: updatedCount,
      ...(snoozeMirrorOutcomes.length > 0 ? { SnoozeMirrorOutcomes: snoozeMirrorOutcomes } : {}),
      ...(errors.length > 0 ? { ErrorMessage: errors.join('; ') } : {}),
    };
  }

  public override async ListDeletedItems(
    ctx: InboxChannelProviderContext,
    options?: { Limit?: number },
  ): Promise<InboxListDeletedItemsProviderResult> {
    let auth: GmailResolvedAuth;
    try {
      auth = await this.resolveGmailAuth(ctx);
    } catch (err) {
      return {
        Success: false,
        SyncedThreads: 0,
        SyncedMessages: 0,
        ErrorMessage: err instanceof Error ? err.message : String(err),
      };
    }

    const maxResults = Math.max(1, Math.min(50, Math.floor(options?.Limit ?? 50)));
    try {
      const listRes = await gmailFetchJson<{ messages?: Array<{ id?: string; threadId?: string }> }>(
        auth.AccessToken,
        `/messages?labelIds=TRASH&includeSpamTrash=true&maxResults=${maxResults}`,
        'messages.list(TRASH)',
      );
      const ids = (listRes.messages ?? [])
        .map((m) => m.id?.trim())
        .filter((id): id is string => Boolean(id));
      if (ids.length === 0) {
        return { Success: true, SyncedThreads: 0, SyncedMessages: 0 };
      }

      const catalog = await this.fetchLabelCatalog(auth.AccessToken);
      const items: NormalizedSyncItem[] = [];
      for (const msgId of ids) {
        try {
          const fullMsg = await gmailFetchJson<GmailMessageResource>(
            auth.AccessToken,
            `/messages/${encodeURIComponent(msgId)}?format=full`,
            'messages.get(TRASH)',
          );
          const extracted = ExtractGmailMimeContent(fullMsg.payload);
          const mapped = this.mapGmailMessageToSyncItem(
            fullMsg,
            auth.Mailbox,
            catalog,
            ctx.InternalDomains ?? [],
            extracted,
            null,
          );
          items.push({ ...mapped, IsDeleted: true, IsArchived: false });
        } catch (err) {
          if (isGmailHttpError(err) && err.StatusCode === 404) {
            continue;
          }
          LogError(
            `GmailOAuthInboxProvider.ListDeletedItems skipped message '${msgId}': ${err instanceof Error ? err.message : String(err)}`,
          );
        }
      }

      if (items.length === 0) {
        return { Success: true, SyncedThreads: 0, SyncedMessages: 0 };
      }
      const persisted = await PersistNormalizedSyncItems(
        { ...ctx, ChannelDriver: this },
        items,
        'GmailOAuthInboxProvider.ListDeletedItems',
      );
      return {
        Success: true,
        SyncedThreads: persisted.SyncedThreads,
        SyncedMessages: persisted.SyncedMessages,
      };
    } catch (err) {
      return {
        Success: false,
        SyncedThreads: 0,
        SyncedMessages: 0,
        ErrorMessage: err instanceof Error ? err.message : String(err),
      };
    }
  }

  public override async EmptyTrash(
    ctx: InboxChannelProviderContext,
  ): Promise<InboxEmptyTrashProviderResult> {
    let auth: GmailResolvedAuth;
    try {
      auth = await this.resolveGmailAuth(ctx);
    } catch (err) {
      return {
        Success: false,
        PropagatedToSource: false,
        DeletedCount: 0,
        ErrorMessage: err instanceof Error ? err.message : String(err),
      };
    }

    const allIds: string[] = [];
    let pageToken: string | undefined;
    const maxPages = 20;
    try {
      for (let page = 0; page < maxPages; page++) {
        const query =
          `/messages?labelIds=TRASH&includeSpamTrash=true&maxResults=100` +
          (pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : '');
        const listRes = await gmailFetchJson<{
          messages?: Array<{ id?: string }>;
          nextPageToken?: string;
        }>(auth.AccessToken, query, 'messages.list(TRASH:empty)');
        for (const row of listRes.messages ?? []) {
          if (row.id?.trim()) allIds.push(row.id.trim());
        }
        pageToken = listRes.nextPageToken?.trim() || undefined;
        if (!pageToken) break;
      }
    } catch (err) {
      return {
        Success: false,
        PropagatedToSource: false,
        DeletedCount: 0,
        ErrorMessage: err instanceof Error ? err.message : String(err),
      };
    }

    const hasMore = Boolean(pageToken);
    if (allIds.length === 0) {
      return { Success: !hasMore, PropagatedToSource: true, DeletedCount: 0, ...(hasMore ? { HasMore: true } : {}) };
    }

    let deletedCount = 0;
    const errors: string[] = [];
    const batchSize = 500; // Gmail messages.batchDelete allows up to 1,000 IDs per call; 500 keeps payload sizes modest
    let scopeDenied = false;
    for (let i = 0; i < allIds.length && !scopeDenied; i += batchSize) {
      const chunk = allIds.slice(i, i + batchSize);
      try {
        await gmailFetchJson<void>(
          auth.AccessToken,
          '/messages/batchDelete',
          'messages.batchDelete(TRASH)',
          { method: 'POST', body: { ids: chunk } },
        );
        deletedCount += chunk.length;
      } catch (batchErr) {
        if (isGmailHttpError(batchErr) && batchErr.StatusCode === 403) {
          errors.push(
            "Gmail Empty Deleted requires the 'https://mail.google.com/' OAuth scope. Reconnect Google with full Gmail access to permanently empty Trash.",
          );
          scopeDenied = true;
          break;
        }
        for (const msgId of chunk) {
          try {
            await gmailFetchJson<void>(
              auth.AccessToken,
              `/messages/${encodeURIComponent(msgId)}`,
              'messages.delete(TRASH)',
              { method: 'DELETE' },
            );
            deletedCount++;
          } catch (delErr) {
            if (isGmailHttpError(delErr) && delErr.StatusCode === 404) {
              deletedCount++;
            } else if (isGmailHttpError(delErr) && delErr.StatusCode === 403) {
              errors.push(
                "Gmail Empty Deleted requires the 'https://mail.google.com/' OAuth scope. Reconnect Google with full Gmail access to permanently empty Trash.",
              );
              scopeDenied = true;
              break;
            } else {
              errors.push(delErr instanceof Error ? delErr.message : String(delErr));
            }
          }
        }
      }
    }

    if (hasMore) {
      errors.push(
        'Gmail Trash has more items than could be emptied in one pass; run Empty Deleted again to finish.',
      );
    }
    return {
      Success: errors.length === 0 && !hasMore,
      PropagatedToSource: deletedCount > 0,
      DeletedCount: deletedCount,
      ...(hasMore ? { HasMore: true } : {}),
      ...(errors.length > 0 ? { ErrorMessage: errors.join('; ') } : {}),
    };
  }

  private async applyGmailSnoozeMirror(
    ctx: InboxChannelProviderContext,
    targets: ReadonlyArray<InboxSnoozeMirrorTarget>,
  ): Promise<InboxChannelActionResult> {
    let auth: GmailResolvedAuth;
    try {
      auth = await this.resolveGmailAuth(ctx);
    } catch (err) {
      return {
        Success: false,
        PropagatedToSource: false,
        UpdatedCount: 0,
        ErrorMessage: err instanceof Error ? err.message : String(err),
      };
    }

    const cacheKey = BuildSnoozeMirrorCacheKey(
      'GmailOAuth',
      ctx.Account.ID,
      auth.Mailbox,
      GetSnoozeMirrorProviderScope(ctx.Provider),
    );
    const res = await MirrorGmailMessagesToSnoozeLabel({
      CacheKey: cacheKey,
      Targets: targets,
      ListLabels: async (): Promise<ReadonlyArray<GmailSnoozeLabelDescriptor>> => {
        const catalog = await this.fetchLabelCatalog(auth.AccessToken, SNOOZE_MIRROR_HTTP_TIMEOUT_MS);
        return catalog.Labels.map((l) => ({ ID: l.id, Name: l.name }));
      },
      CreateLabel: async (name: string): Promise<GmailSnoozeLabelDescriptor> => {
        const created = await gmailFetchJson<GmailLabelResource>(auth.AccessToken, '/labels', 'labels.create', {
          method: 'POST',
          timeoutMs: SNOOZE_MIRROR_HTTP_TIMEOUT_MS,
          body: {
            name,
            labelListVisibility: 'labelShow',
            messageListVisibility: 'show',
          },
        });
        return { ID: created.id, Name: created.name || name };
      },
      GetMessageLabels: (providerMsgId) => this.probeGmailMessageLabels(auth.AccessToken, providerMsgId),
      ModifyMessage: async (providerMsgId, body) => {
        await gmailFetchJson<GmailMessageResource>(
          auth.AccessToken,
          `/messages/${encodeURIComponent(providerMsgId)}/modify`,
          'messages.modify(SnoozeMirror)',
          { method: 'POST', body, timeoutMs: SNOOZE_MIRROR_HTTP_TIMEOUT_MS },
        );
      },
    });
    return {
      Success: res.Success,
      PropagatedToSource: res.PropagatedToSource,
      UpdatedCount: res.UpdatedCount,
      SnoozeMirrorOutcomes: res.Outcomes,
      ...(res.ErrorMessage ? { ErrorMessage: res.ErrorMessage } : {}),
    };
  }

  private async probeGmailMessageLabels(
    accessToken: string,
    providerMsgId: string,
  ): Promise<GmailMessageLabelsProbe> {
    try {
      const msg = await gmailFetchJson<GmailMessageResource>(
        accessToken,
        `/messages/${encodeURIComponent(providerMsgId)}?format=minimal`,
        'messages.get(minimal:snoozeMirror)',
        { timeoutMs: SNOOZE_MIRROR_HTTP_TIMEOUT_MS },
      );
      return { Exists: true, LabelIds: [...(msg.labelIds ?? [])] };
    } catch (err) {
      if (isGmailHttpError(err) && err.StatusCode === 404) {
        return { Exists: false, LabelIds: [] };
      }
      throw err;
    }
  }

  private async loadKnownMirroredProviderIds(ctx: InboxChannelProviderContext): Promise<ReadonlySet<string>> {
    const out = new Set<string>();
    try {
      const rv = RunView.FromMetadataProvider(ctx.Provider);
      const res = await rv.RunView<{ ProviderMessageID?: string | null; MetadataJSON?: string | null }>(
        {
          EntityName: 'MJ: Inbox Messages',
          Fields: ['ProviderMessageID', 'MetadataJSON'],
          ExtraFilter: `AccountID = '${EscapeSQLString(ctx.Account.ID)}' AND MetadataJSON LIKE '%snoozeMirror%'`,
          IgnoreMaxRows: true,
          BypassCache: true,
          ResultType: 'simple',
        },
        ctx.Principal.ContextUser,
      );
      if (!res.Success) {
        return out;
      }
      for (const row of res.Results) {
        const providerId = row.ProviderMessageID?.trim();
        if (!providerId) continue;
        if (ParseMessageSnoozeMirror(row.MetadataJSON)) {
          out.add(providerId);
        }
      }
    } catch {
      // Non-fatal: fall back to empty set so sync still succeeds cleanly.
    }
    return out;
  }

  public override GetDeclaredActions(): ReadonlyArray<ProviderActionDescriptor> {
    return GMAIL_DECLARED_ACTIONS;
  }

  public override async ExecuteProviderAction(
    ctx: InboxChannelProviderContext,
    input: InboxExecuteProviderActionInput,
  ): Promise<InboxExecuteProviderActionResult> {
    const key = input.ActionKey.trim().toLowerCase();

    if (key === 'gmail.applylabels') {
      const labels = extractLabelsParam(input.Params);
      const rawMode = typeof input.Params?.['mode'] === 'string' ? input.Params['mode'].trim().toLowerCase() : 'add';
      const mode: 'add' | 'remove' | 'replace' =
        rawMode === 'remove' || rawMode === 'replace' ? rawMode : 'add';
      if (labels.length === 0 && mode !== 'replace') {
        return {
          Success: false,
          PropagatedToSource: false,
          ErrorMessage: 'gmail.applyLabels requires at least one label name.',
        };
      }
      const res = await this.SetSourceTags(ctx, {
        ThreadProviderID: input.ThreadProviderID,
        ProviderMessageIDs: input.ProviderMessageIDs,
        Tags: labels,
        Mode: mode,
      });
      return {
        Success: res.Success,
        PropagatedToSource: res.PropagatedToSource,
        ...(res.PropagatedToSource
          ? {
              UndoToken: {
                action: 'gmail.applyLabels',
                mode,
                labels: labels.join(','),
                appliedTags: res.AppliedTags.join(','),
                updatedCount: res.UpdatedCount ?? 0,
              },
            }
          : {}),
        ...(res.ErrorMessage ? { ErrorMessage: res.ErrorMessage } : {}),
      };
    }

    if (key === 'gmail.archive') {
      const rawTarget =
        (typeof input.Params?.['folder'] === 'string' ? input.Params['folder'] : '') ||
        (typeof input.Params?.['label'] === 'string' ? input.Params['label'] : '') ||
        (typeof input.Params?.['destinationId'] === 'string' ? input.Params['destinationId'] : '');
      const trimmedTarget = rawTarget.trim();
      if (!trimmedTarget || trimmedTarget.toLowerCase() === 'archive') {
        const res = await this.ApplyAction(ctx, {
          Action: 'Archive',
          ThreadProviderID: input.ThreadProviderID,
          ProviderMessageIDs: input.ProviderMessageIDs,
        });
        return {
          Success: res.Success,
          PropagatedToSource: res.PropagatedToSource,
          ...(res.PropagatedToSource
            ? { UndoToken: { previousFolderId: 'INBOX', action: 'Reopen', updatedCount: res.UpdatedCount ?? 0 } }
            : {}),
          ...(res.ErrorMessage ? { ErrorMessage: res.ErrorMessage } : {}),
        };
      }
      if (trimmedTarget.toLowerCase() === 'inbox') {
        const res = await this.ApplyAction(ctx, {
          Action: 'Reopen',
          ThreadProviderID: input.ThreadProviderID,
          ProviderMessageIDs: input.ProviderMessageIDs,
        });
        return {
          Success: res.Success,
          PropagatedToSource: res.PropagatedToSource,
          ...(res.PropagatedToSource
            ? { UndoToken: { previousFolderId: 'archive', action: 'Archive', updatedCount: res.UpdatedCount ?? 0 } }
            : {}),
          ...(res.ErrorMessage ? { ErrorMessage: res.ErrorMessage } : {}),
        };
      }
      return this.moveMessagesToLabelAndArchive(ctx, input.ProviderMessageIDs, trimmedTarget);
    }

    if (key === 'gmail.star') {
      const starred = resolveStarredParam(input.Params);
      const res = await this.ApplyAction(ctx, {
        Action: starred ? 'Star' : 'Unstar',
        ThreadProviderID: input.ThreadProviderID,
        ProviderMessageIDs: input.ProviderMessageIDs,
      });
      return {
        Success: res.Success,
        PropagatedToSource: res.PropagatedToSource,
        ...(res.PropagatedToSource
          ? { UndoToken: { previousStarred: !starred, starred, updatedCount: res.UpdatedCount ?? 0 } }
          : {}),
        ...(res.ErrorMessage ? { ErrorMessage: res.ErrorMessage } : {}),
      };
    }

    return super.ExecuteProviderAction(ctx, input);
  }

  private async moveMessagesToLabelAndArchive(
    ctx: InboxChannelProviderContext,
    providerMessageIds: ReadonlyArray<string>,
    targetLabelNameOrId: string,
  ): Promise<InboxExecuteProviderActionResult> {
    const realIds = providerMessageIds
      .map((id) => id.trim())
      .filter((id) => id.length > 0 && !IsPlaceholderProviderMessageId(id));
    if (realIds.length === 0) {
      return { Success: true, PropagatedToSource: false };
    }

    let auth: GmailResolvedAuth;
    let targetLabel: GmailLabelResource;
    try {
      auth = await this.resolveGmailAuth(ctx);
      const catalog = await this.fetchLabelCatalog(auth.AccessToken);
      const byId = catalog.ById.get(targetLabelNameOrId);
      targetLabel = byId ?? (await this.ensureUserLabelId(auth.AccessToken, catalog, targetLabelNameOrId));
    } catch (err) {
      return {
        Success: false,
        PropagatedToSource: false,
        ErrorMessage: err instanceof Error ? err.message : String(err),
      };
    }

    let movedCount = 0;
    const errors: string[] = [];
    for (const msgId of realIds) {
      try {
        await gmailFetchJson<GmailMessageResource>(
          auth.AccessToken,
          `/messages/${encodeURIComponent(msgId)}/modify`,
          'messages.modify(archiveToLabel)',
          {
            method: 'POST',
            body: {
              addLabelIds: [targetLabel.id],
              removeLabelIds: ['INBOX'],
            },
          },
        );
        movedCount++;
      } catch (err) {
        errors.push(err instanceof Error ? err.message : String(err));
      }
    }

    return {
      Success: errors.length === 0,
      PropagatedToSource: movedCount > 0,
      ...(movedCount > 0
        ? {
            UndoToken: {
              previousFolderId: 'INBOX',
              addedLabelId: targetLabel.id,
              labelName: targetLabel.name,
              movedCount,
            },
          }
        : {}),
      ...(errors.length > 0 ? { ErrorMessage: errors.join('; ') } : {}),
    };
  }
}
