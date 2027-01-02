/**
 * Pure L0 Channel Container Metadata & Legacy Subject Resolution Engine.
 * 100% provider-agnostic (zero hardcoded vendor names or prefixes): extracts structured
 * Team/Workspace/Space (`ContainerName`), `#Channel` (`SubContainerName`), and validated
 * deep-link URLs (`ContainerDeepLinkUrl`) from thread models, provider `MetadataJSON`,
 * and already-synced legacy `(Team / #Channel)` subjects.
 */

import type {
  InboxChannelTypeModel,
  InboxConversationModel,
  InboxThreadModel,
} from '../types/inbox-models.js';
import { ValidateSafeHttpsUrl } from './attachment-preview.engine.js';
import {
  IsChannelThreadedModel,
  ResolveThreadCapabilities,
} from './channel-capabilities.engine.js';

const PROVIDER_SUFFIX_TRIM_RE = /\s+(?:channels?|chat|spaces?|messages?)$/i;
const SPACE_CHANNEL_SUFFIX_TRIM_RE = /\s+(?:channels?|spaces?|messages?)$/i;
/** Strict single-token `#channel-slug` (starts with a Unicode letter, no whitespace — rejects `#1234` and prose). */
const SINGLE_SLUG_CHANNEL_RE = /^#[\p{L}][\p{L}\p{N}._-]*$/u;
/** Channel name inside an explicit `(Team / #Channel)` suffix (starts with a letter, no sentence punctuation). */
const PAREN_PAIR_CHANNEL_RE = /^#[\p{L}][\p{L}\p{N}._\-\s]{0,79}$/u;
const SENTENCE_PUNCTUATION_RE = /[:;?!]/;

/** Parsed result of a legacy parenthesized or channel-only subject line. */
export interface ParsedLegacyChannelSubject {
  CleanSubject: string;
  ContainerName: string | null;
  SubContainerName: string | null;
}

/** Provider-agnostic structured channel context resolved for rendering a thread. */
export interface InboxResolvedChannelContext {
  /** True when the thread's resolved `ConversationModel` is `'channel-threaded'`. */
  IsChannelThread: boolean;
  /** Parent Team / Workspace / Space name (e.g. `"Northstar Industrial"`), if known. */
  ContainerName: string | null;
  /** Sub-container / channel / room name without leading `#` (e.g. `"General"`), if known. */
  SubContainerName: string | null;
  /** Channel display label prefixed with `#` (e.g. `"#General"`), or `null` when unknown. */
  ChannelHashtagLabel: string | null;
  /** Clean post title with legacy `(Team / #Channel)` or exact channel prefix removed. */
  CleanSubject: string;
  /** Strictly validated `https://` deep-link URL to open this post/channel in the source app. */
  DeepLinkUrl: string | null;
  /** Concise provider display name for `"Open in <Provider>"` links (e.g. `"Teams"`, `"Slack"`). */
  ProviderShortLabel: string;
}

/** Structured channel metadata extracted from a message's `MetadataJSON` object. */
export interface ExtractedChannelContainerMetadata {
  ContainerName: string | null;
  SubContainerName: string | null;
  ContainerDeepLinkUrl: string | null;
  /** Explicit per-thread conversation model override declared in provider metadata, if any. */
  ConversationModelOverride: InboxConversationModel | null;
}

function cleanText(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  return trimmed.length > 0 ? trimmed : null;
}

/** Normalize a channel / room name by trimming whitespace and stripping leading `#` characters. */
export function NormalizeChannelSubContainerName(raw: unknown): string | null {
  const cleaned = cleanText(raw);
  if (!cleaned) return null;
  let start = 0;
  while (start < cleaned.length && cleaned[start] === '#') {
    start++;
  }
  const stripped = cleaned.slice(start).trim();
  return stripped.length > 0 ? stripped : null;
}

/**
 * Derive a concise provider label for `"Open in <Provider>"` buttons strictly from
 * `ChannelDisplayName` metadata (e.g. `"Teams Channels"` -> `"Teams"`, `"Google Chat Spaces"` -> `"Google Chat"`).
 */
export function FormatProviderShortLabel(channelDisplayName: string | null | undefined): string {
  const raw = cleanText(channelDisplayName);
  if (!raw) return 'Source';
  const withoutContainerSuffix = raw.replace(SPACE_CHANNEL_SUFFIX_TRIM_RE, '').trim();
  if (withoutContainerSuffix.toLowerCase() === 'google chat') {
    return 'Google Chat';
  }
  const trimmed = raw.replace(PROVIDER_SUFFIX_TRIM_RE, '').trim();
  return trimmed.length > 0 ? trimmed : raw;
}

function isValidChannelNameInPair(tokenWithHash: string, allowSpaces: boolean): boolean {
  const trimmed = tokenWithHash.trim();
  if (!trimmed.startsWith('#') || SENTENCE_PUNCTUATION_RE.test(trimmed)) {
    return false;
  }
  return allowSpaces ? PAREN_PAIR_CHANNEL_RE.test(trimmed) : SINGLE_SLUG_CHANNEL_RE.test(trimmed);
}

/**
 * Parse a `Team / #Channel` or `#Channel` segment inside a legacy subject string in strictly linear time.
 * Strict rules eliminate false positives on ordinary subjects like:
 * - `"Fix login bug (#1234)"` (digits after `#`)
 * - `"#1 priority: ship the release"` (digits + prose)
 * - `"See docs/#setup for details"` (path slash without spaces + prose)
 * - `"Compare A / #B options"` (whole-string unparenthesized prose with spaces in channel token)
 * - `"Budget (Q3 2026)"` (no `#`)
 */
function parseChannelTokenPair(
  raw: string,
  allowMultiWordChannelInSlashPair: boolean,
): {
  ContainerName: string | null;
  SubContainerName: string;
} | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  // Pattern 1: "Container / #Channel" (requires spaced ` / #` separator — rejects URLs/paths like `docs/#setup`)
  const slashHashIdx = trimmed.lastIndexOf(' / #');
  if (slashHashIdx > 0) {
    const container = trimmed.slice(0, slashHashIdx).trim();
    const channelWithHash = trimmed.slice(slashHashIdx + 3).trim();
    if (
      container &&
      !SENTENCE_PUNCTUATION_RE.test(container) &&
      isValidChannelNameInPair(channelWithHash, allowMultiWordChannelInSlashPair)
    ) {
      const sub = NormalizeChannelSubContainerName(channelWithHash);
      if (sub) {
        return { ContainerName: container, SubContainerName: sub };
      }
    }
  }

  // Pattern 2: single-slug "#Channel" (must start with a letter and contain no whitespace)
  if (SINGLE_SLUG_CHANNEL_RE.test(trimmed)) {
    const sub = NormalizeChannelSubContainerName(trimmed);
    if (sub) {
      return { ContainerName: null, SubContainerName: sub };
    }
  }

  return null;
}

/**
 * Gracefully parse legacy channel thread subjects such as:
 * - `"Quarterly Architecture Review (Northstar Industrial / #General)"`
 * - `"Quarterly Architecture Review (v2) (Northstar Industrial / #Engineering)"`
 * - `"Quarterly Review (#Announcements)"`
 * - `"Northstar Industrial / #General"`
 * - `"#general"`
 *
 * Uses linear-time string scans (zero backtracking regexes) and rejects issue numbers (`#1234`),
 * numbered priorities (`#1 priority: ...`), URL paths (`docs/#setup`), and normal parentheticals (`(Draft)`).
 */
export function ParseLegacyChannelSubject(
  subject: string | null | undefined,
): ParsedLegacyChannelSubject {
  const raw = (subject ?? '').trim();
  if (!raw || raw === '(No subject)') {
    return { CleanSubject: '', ContainerName: null, SubContainerName: null };
  }

  // Case A: Trailing parenthetical "... (Container / #Channel)" or "... (#ChannelSlug)"
  if (raw.endsWith(')')) {
    const openIdx = raw.lastIndexOf('(');
    if (openIdx > 0) {
      const inner = raw.slice(openIdx + 1, -1).trim();
      const innerParsed = parseChannelTokenPair(inner, /* allowMultiWordChannelInSlashPair */ true);
      if (innerParsed) {
        const cleanTitle = raw.slice(0, openIdx).trim();
        return {
          CleanSubject: cleanTitle,
          ContainerName: innerParsed.ContainerName,
          SubContainerName: innerParsed.SubContainerName,
        };
      }
    }
  }

  // Case B: Entire subject is "Container / #ChannelSlug" or "#ChannelSlug" (strict single-slug channel)
  const wholeParsed = parseChannelTokenPair(raw, /* allowMultiWordChannelInSlashPair */ false);
  if (wholeParsed) {
    return {
      CleanSubject: '',
      ContainerName: wholeParsed.ContainerName,
      SubContainerName: wholeParsed.SubContainerName,
    };
  }

  return { CleanSubject: raw, ContainerName: null, SubContainerName: null };
}

function normalizeMetadataConversationModel(raw: unknown): InboxConversationModel | null {
  if (raw === 'channel-thread' || raw === 'channel-threaded') return 'channel-threaded';
  if (raw === 'chat-stream' || raw === 'email-threaded') return raw;
  return null;
}

/**
 * Extract strictly provider-agnostic structured channel container metadata from a parsed
 * `MJ: Inbox Messages.MetadataJSON` object (zero vendor-specific property names in L0).
 */
export function ExtractChannelContainerMetadataFromObject(
  meta: Record<string, unknown> | null | undefined,
): ExtractedChannelContainerMetadata {
  if (!meta || typeof meta !== 'object' || Array.isArray(meta)) {
    return {
      ContainerName: null,
      SubContainerName: null,
      ContainerDeepLinkUrl: null,
      ConversationModelOverride: null,
    };
  }

  const explicitModel = normalizeMetadataConversationModel(meta['conversationModel']);
  if (explicitModel === 'chat-stream' || meta['isDirectMessage'] === true) {
    return {
      ContainerName: null,
      SubContainerName: null,
      ContainerDeepLinkUrl: null,
      ConversationModelOverride: 'chat-stream',
    };
  }

  const containerName =
    cleanText(meta['containerName']) ??
    cleanText(meta['workspaceName']) ??
    cleanText(meta['spaceName']) ??
    cleanText(meta['groupName']) ??
    null;

  const subContainerName =
    NormalizeChannelSubContainerName(meta['subContainerName']) ??
    NormalizeChannelSubContainerName(meta['channelName']) ??
    null;

  const rawDeepLink =
    cleanText(meta['containerDeepLinkUrl']) ??
    cleanText(meta['webUrl']) ??
    cleanText(meta['deepLinkUrl']) ??
    cleanText(meta['channelWebUrl']) ??
    null;

  const deepLinkUrl = rawDeepLink ? (ValidateSafeHttpsUrl(rawDeepLink) ?? null) : null;

  return {
    ContainerName: containerName,
    SubContainerName: subContainerName,
    ContainerDeepLinkUrl: deepLinkUrl,
    ConversationModelOverride: explicitModel,
  };
}

/**
 * Parse strictly provider-agnostic structured channel container metadata from a raw `MetadataJSON` string.
 */
export function ExtractChannelContainerMetadataFromJson(
  metadataJson: string | null | undefined,
): ExtractedChannelContainerMetadata {
  if (!metadataJson || !metadataJson.trim()) {
    return {
      ContainerName: null,
      SubContainerName: null,
      ContainerDeepLinkUrl: null,
      ConversationModelOverride: null,
    };
  }
  try {
    const parsed: unknown = JSON.parse(metadataJson);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return ExtractChannelContainerMetadataFromObject(parsed as Record<string, unknown>);
    }
  } catch {
    // Ignore malformed metadata JSON
  }
  return {
    ContainerName: null,
    SubContainerName: null,
    ContainerDeepLinkUrl: null,
    ConversationModelOverride: null,
  };
}

function stripExactMatchingContainerSuffix(
  rawSubject: string,
  containerName: string | null,
  subContainerName: string | null,
): string {
  let cleanSubject = rawSubject.trim();
  if (!cleanSubject || cleanSubject === '(No subject)') return '';
  if (!containerName && !subContainerName) return cleanSubject;

  const expectedPairs = new Set<string>();
  const cLower = containerName?.toLowerCase() ?? '';
  const sLower = subContainerName?.toLowerCase() ?? '';
  if (cLower && sLower) {
    expectedPairs.add(`${cLower} / #${sLower}`);
    expectedPairs.add(`${cLower} / ${sLower}`);
    expectedPairs.add(`${cLower}/#${sLower}`);
  }
  if (sLower) {
    expectedPairs.add(`#${sLower}`);
    expectedPairs.add(sLower);
  }

  // Strip trailing parenthetical ONLY when it matches the thread's own known container/channel
  if (cleanSubject.endsWith(')')) {
    const openIdx = cleanSubject.lastIndexOf('(');
    if (openIdx > 0) {
      const innerLower = cleanSubject.slice(openIdx + 1, -1).trim().toLowerCase();
      if (expectedPairs.has(innerLower)) {
        cleanSubject = cleanSubject.slice(0, openIdx).trim();
      }
    }
  }

  // Avoid repeating the exact channel/container name verbatim as a fake post title
  if (cleanSubject && expectedPairs.has(cleanSubject.toLowerCase())) {
    return '';
  }

  return cleanSubject;
}

/**
 * Resolve complete, provider-agnostic channel context for a thread from its capabilities,
 * structured container fields, and (ONLY when structured container fields are absent on legacy DB rows)
 * parenthesized legacy subject lines.
 */
export function ResolveThreadChannelContext(
  thread: Pick<
    InboxThreadModel,
    | 'Subject'
    | 'ChannelShape'
    | 'ChannelDisplayName'
    | 'ChannelTypeID'
    | 'SourceChannelKind'
    | 'Capabilities'
    | 'ContainerName'
    | 'SubContainerName'
    | 'ContainerDeepLinkUrl'
  > | null | undefined,
  channelTypes?: ReadonlyArray<InboxChannelTypeModel>,
): InboxResolvedChannelContext {
  if (!thread) {
    return {
      IsChannelThread: false,
      ContainerName: null,
      SubContainerName: null,
      ChannelHashtagLabel: null,
      CleanSubject: '',
      DeepLinkUrl: null,
      ProviderShortLabel: 'Source',
    };
  }

  const caps = ResolveThreadCapabilities(thread, channelTypes);
  const providerShortLabel = FormatProviderShortLabel(thread.ChannelDisplayName);
  const isChannelThread = IsChannelThreadedModel(caps);

  if (!isChannelThread) {
    return {
      IsChannelThread: false,
      ContainerName: null,
      SubContainerName: null,
      ChannelHashtagLabel: null,
      CleanSubject: (thread.Subject ?? '').trim(),
      DeepLinkUrl: null,
      ProviderShortLabel: providerShortLabel,
    };
  }

  const structuredContainer = cleanText(thread.ContainerName);
  const structuredSub = NormalizeChannelSubContainerName(thread.SubContainerName);
  const hasStructuredMetadata = Boolean(structuredContainer || structuredSub);

  let containerName: string | null;
  let subContainerName: string | null;
  let cleanSubject: string;

  if (hasStructuredMetadata) {
    // Structured metadata is authoritative: never heuristically parse arbitrary subjects!
    // Only strip a trailing parenthetical or verbatim title matching the known container/channel.
    containerName = structuredContainer;
    subContainerName = structuredSub;
    cleanSubject = stripExactMatchingContainerSuffix(
      thread.Subject ?? '',
      containerName,
      subContainerName,
    );
  } else {
    // Legacy DB row without structured metadata: gracefully parse `(Team / #Channel)` / `#channel`.
    const parsedLegacy = ParseLegacyChannelSubject(thread.Subject);
    containerName = parsedLegacy.ContainerName;
    subContainerName = parsedLegacy.SubContainerName;
    cleanSubject = parsedLegacy.CleanSubject;
  }

  const deepLinkUrl = thread.ContainerDeepLinkUrl
    ? (ValidateSafeHttpsUrl(thread.ContainerDeepLinkUrl) ?? null)
    : null;

  return {
    IsChannelThread: true,
    ContainerName: containerName,
    SubContainerName: subContainerName,
    ChannelHashtagLabel: subContainerName ? `#${subContainerName}` : null,
    CleanSubject: cleanSubject,
    DeepLinkUrl: deepLinkUrl,
    ProviderShortLabel: providerShortLabel,
  };
}
