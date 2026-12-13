import {
    DEFAULT_EXCLUDED_SENSITIVITY_LABELS,
    IsDirectMessageChannelId,
    type MJUserConnectedAccountEntity,
    type MJUserWorkSurfacePreferenceEntity,
    type MJWorkSurfaceTypeEntity,
    type WorkActivityKind,
    type WorkActivityParticipant,
    type WorkSurfaceExclusionRules,
    type WorkSurfaceSelectedChannel,
} from '@memberjunction/core-entities';
import { SafeJSONParse } from '@memberjunction/global';

/** Maximum characters retained in sanitized work-surface errors stored in LastError or job failure summaries (F13). */
export const DEFAULT_SANITIZED_ERROR_MAX_CHARS = 180;
/** Maximum characters retained for a machine-readable upstream provider error code (F13). */
const MAX_SAFE_ERROR_CODE_CHARS = 64;

/** Server-only OAuth bundle resolved strictly for the owning user's connected account. */
export interface WorkSurfaceOAuthContext {
    ConnectedAccount: MJUserConnectedAccountEntity;
    AccessToken: string;
    AllowedScopes?: readonly string[] | null;
}

/**
 * Ephemeral item returned by a {@link BaseWorkSurfaceSource} subclass during sync or fetch.
 * Notice: `SnippetForSummary` is used ONLY in memory to generate a short summary and is NEVER
 * persisted as a raw body column in `MJ: Work Activities`.
 */
export interface ObservedWorkSurfaceItem {
    ExternalItemKey: string;
    ExternalThreadKey?: string | null;
    ChannelOrFolderKey?: string | null;
    ActivityKind: WorkActivityKind;
    SubjectOrTitle?: string | null;
    Participants?: readonly WorkActivityParticipant[];
    OccurredAt: Date;
    DeepLinkURL?: string | null;
    SensitivityLabel?: string | null;
    IsPrivate?: boolean;
    IsDirectMessage?: boolean;
    SenderAddress?: string | null;
    FolderOrLabelKeys?: readonly string[];
    /** Ephemeral preview/text passed to the summarizer in memory only — never stored raw. */
    SnippetForSummary?: string | null;
    SourceEntityID?: string | null;
    SourceRecordID?: string | null;
}

/** Batch returned by {@link BaseWorkSurfaceSource.ListChanges}. */
export interface WorkSurfaceChangeBatch {
    Items: readonly ObservedWorkSurfaceItem[];
    NextCursor: string | null;
}

/** Webhook verification result returned by {@link BaseWorkSurfaceSource.VerifyNotification}. */
export interface WorkSurfaceNotificationVerificationResult {
    Valid: boolean;
    Reason?: string;
    ExternalItemKeys?: readonly string[];
    SubscriptionExternalID?: string | null;
}

/** Outcome of summarizing a single observed work-surface item. */
export interface WorkSurfaceSummaryResult {
    Summary: string;
    CostUSD: number;
}

/** Injectable summarizer seam for {@link BaseWorkSurfaceSource} (deterministic in unit tests). */
export interface IWorkSurfaceSummarizer {
    Summarize(
        item: ObservedWorkSurfaceItem,
        surfaceType: MJWorkSurfaceTypeEntity
    ): Promise<WorkSurfaceSummaryResult>;
}

/** Aggregate result returned by {@link BaseWorkSurfaceSource.SyncForUserPreference}. */
export interface WorkSurfaceSyncResult {
    SurfaceCode: string;
    PreferenceID: string;
    Status: 'Synced' | 'Disabled' | 'NotConnected' | 'CostCapReached' | 'Error';
    ItemsFetched: number;
    ItemsExcluded: number;
    ItemsDeduplicated: number;
    ItemsRecorded: number;
    SpendAddedUSD: number;
    NextCursor: string | null;
    ErrorMessage?: string;
}

function normalizeToken(value: string | null | undefined): string {
    return (value ?? '').trim().toLowerCase();
}

function normalizeTokenSet(values: readonly string[] | undefined): Set<string> {
    const out = new Set<string>();
    if (!values) {
        return out;
    }
    for (const v of values) {
        const clean = normalizeToken(v);
        if (clean.length > 0) {
            out.add(clean);
        }
    }
    return out;
}

function extractEmailDomain(address: string | null | undefined): string {
    const normalized = normalizeToken(address);
    const atIndex = normalized.lastIndexOf('@');
    return atIndex > 0 && atIndex < normalized.length - 1 ? normalized.slice(atIndex + 1) : '';
}

/** Safely parses `UserWorkSurfacePreference.ExclusionsJSON`. */
export function ParseWorkSurfaceExclusionRules(
    raw: string | null | undefined
): WorkSurfaceExclusionRules {
    if (!raw || !raw.trim()) {
        return {};
    }
    const parsed = SafeJSONParse<WorkSurfaceExclusionRules>(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        return {};
    }
    return parsed;
}

/** Safely parses `UserWorkSurfacePreference.SelectedChannelsJSON`. */
export function ParseWorkSurfaceSelectedChannels(
    raw: string | null | undefined
): WorkSurfaceSelectedChannel[] {
    if (!raw || !raw.trim()) {
        return [];
    }
    const parsed = SafeJSONParse<WorkSurfaceSelectedChannel[]>(raw);
    if (!Array.isArray(parsed)) {
        return [];
    }
    return parsed.filter(
        (entry): entry is WorkSurfaceSelectedChannel =>
            Boolean(entry && typeof entry === 'object' && typeof entry.id === 'string' && entry.id.trim().length > 0)
    );
}

/**
 * Pure pre-write exclusion gate evaluated BEFORE any LLM summarization or database write.
 * Returns a non-null exclusion reason when the item MUST be dropped (leaving zero activity rows
 * and zero summaries), or `null` when the item is permitted.
 */
export function EvaluateWorkSurfaceExclusion(
    item: ObservedWorkSurfaceItem,
    surfaceType: Pick<MJWorkSurfaceTypeEntity, 'SupportsChannelSelection' | 'SupportsDirectMessages'>,
    preference: Pick<
        MJUserWorkSurfacePreferenceEntity,
        'IncludeDirectMessages' | 'SelectedChannelsJSON' | 'ExclusionsJSON'
    >
): string | null {
    const rules = ParseWorkSurfaceExclusionRules(preference.ExclusionsJSON);

    // 1. Private calendar events / private items are excluded by default unless explicitly opted in.
    if (item.IsPrivate && rules.excludePrivateEvents !== false) {
        return 'private_event';
    }

    // 2. Separate direct-message switch (off by default).
    if (item.IsDirectMessage && !preference.IncludeDirectMessages) {
        return 'direct_messages_disabled';
    }

    // 3. Sensitivity labels (F11): Microsoft Graph `confidential` and `personal` (plus Google Calendar
    //    `confidential`) are excluded by default alongside `private`, in addition to user-configured labels.
    const excludedLabels = normalizeTokenSet(rules.sensitivityLabels);
    for (const defaultLabel of DEFAULT_EXCLUDED_SENSITIVITY_LABELS) {
        if (defaultLabel === 'private' && rules.excludePrivateEvents === false) {
            continue;
        }
        excludedLabels.add(defaultLabel);
    }
    const itemSensitivity = normalizeToken(item.SensitivityLabel);
    if (itemSensitivity && excludedLabels.has(itemSensitivity)) {
        return `sensitivity_label:${itemSensitivity}`;
    }

    // 4. Channel allowlist for chat surfaces (Slack / Teams) when not a direct message.
    //    F13: refuse direct-message IDs placed in SelectedChannelsJSON fail-closed.
    const itemChannel = normalizeToken(item.ChannelOrFolderKey);
    if (surfaceType.SupportsChannelSelection && !item.IsDirectMessage) {
        if (itemChannel && IsDirectMessageChannelId(itemChannel)) {
            return 'direct_message_id_in_channel_selection';
        }
        const selectedChannels = ParseWorkSurfaceSelectedChannels(preference.SelectedChannelsJSON);
        const allowedSet = new Set(
            selectedChannels
                .filter((c) => !IsDirectMessageChannelId(c.id))
                .map((c) => normalizeToken(c.id))
        );
        if (!itemChannel || !allowedSet.has(itemChannel)) {
            return 'channel_not_selected';
        }
    }

    // 5. Explicit channel exclusions.
    const excludedChannels = normalizeTokenSet(rules.channels);
    if (itemChannel && excludedChannels.has(itemChannel)) {
        return `excluded_channel:${itemChannel}`;
    }

    // 6. Folder and label exclusions (mail folders, Gmail labels, calendars).
    const excludedFolders = normalizeTokenSet(rules.folders);
    const excludedMailLabels = normalizeTokenSet(rules.labels);
    const allFolderKeys = [
        ...(itemChannel ? [itemChannel] : []),
        ...(item.FolderOrLabelKeys ?? []).map((k) => normalizeToken(k)).filter(Boolean),
    ];
    for (const key of allFolderKeys) {
        if (excludedFolders.has(key)) {
            return `excluded_folder:${key}`;
        }
        if (excludedMailLabels.has(key)) {
            return `excluded_label:${key}`;
        }
    }

    // 7. Sender & domain exclusions.
    const excludedSenders = normalizeTokenSet(rules.senders);
    const excludedDomains = normalizeTokenSet(rules.domains);
    const candidateAddresses = new Set<string>();
    const senderAddr = normalizeToken(item.SenderAddress);
    if (senderAddr) {
        candidateAddresses.add(senderAddr);
    }
    for (const participant of item.Participants ?? []) {
        const addr = normalizeToken(participant.address);
        if (addr && (!participant.role || normalizeToken(participant.role) === 'from' || normalizeToken(participant.role) === 'organizer' || normalizeToken(participant.role) === 'sender')) {
            candidateAddresses.add(addr);
        }
    }
    for (const addr of candidateAddresses) {
        if (excludedSenders.has(addr)) {
            return `excluded_sender:${addr}`;
        }
        const domain = extractEmailDomain(addr);
        if (domain && excludedDomains.has(domain)) {
            return `excluded_domain:${domain}`;
        }
    }

    return null;
}

/** Formats a UTC YYYY-MM-DD calendar date string for rolling daily cost-cap checks. */
export function FormatUtcDateKey(date: Date = new Date()): string {
    return date.toISOString().slice(0, 10);
}

/**
 * Linear-time `O(n)` scanner stripping markdown `[label](url)` and `![alt](url)` constructs
 * down to their plain label text without any backtracking regular expressions.
 */
function stripMarkdownLinksLinear(input: string): string {
    let out = '';
    let i = 0;
    const len = input.length;
    while (i < len) {
        const isImage = input[i] === '!' && i + 1 < len && input[i + 1] === '[';
        const openBracket = isImage ? i + 1 : input[i] === '[' ? i : -1;
        if (openBracket !== -1) {
            const closeBracket = input.indexOf(']', openBracket + 1);
            if (closeBracket !== -1 && closeBracket + 1 < len && input[closeBracket + 1] === '(') {
                const closeParen = input.indexOf(')', closeBracket + 2);
                if (closeParen !== -1) {
                    out += input.slice(openBracket + 1, closeBracket);
                    i = closeParen + 1;
                    continue;
                }
            }
        }
        out += input[i];
        i++;
    }
    return out;
}

/**
 * Validates and normalizes an external reference URL, allowing only `https:` or `http:` schemes,
 * percent-encoding markdown/HTML metacharacters so URLs cannot break out of markdown links or
 * inject images, and returning `null` for `javascript:`, `data:`, or malformed strings.
 */
export function SanitizeHttpOrHttpsUrl(raw: string | null | undefined): string | null {
    const trimmed = (raw ?? '').trim();
    if (!trimmed) {
        return null;
    }
    try {
        const parsed = new URL(trimmed);
        if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
            return null;
        }
        return parsed
            .toString()
            .replace(/[()[\]<>!"'`]/g, (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`);
    } catch {
        return null;
    }
}

/**
 * Linear-time `O(n)` word-boundary substring check (no backtracking regular expressions).
 * Returns `true` only when `phrase` appears in `text` bounded on both sides by start/end of
 * string or a non-alphanumeric character, preventing false positives such as `"same"` matching
 * `"sam"` or `"teams"` matching `"ams"`. When `caseSensitive` is `true`, preserves exact casing
 * so uppercase acronyms like `SAM`/`TAM` never match personal names like `"Sam"` or `"Tam"`.
 */
export function ContainsWordBoundaryPhrase(
    text: string,
    phrase: string,
    caseSensitive = false
): boolean {
    const haystack = caseSensitive ? text : text.toLowerCase();
    const needle = caseSensitive ? phrase.trim() : phrase.trim().toLowerCase();
    if (!needle) {
        return false;
    }
    let searchFrom = 0;
    while (searchFrom <= haystack.length - needle.length) {
        const idx = haystack.indexOf(needle, searchFrom);
        if (idx === -1) {
            return false;
        }
        const beforeOk = idx === 0 || !isAsciiAlphaNum(haystack.charCodeAt(idx - 1));
        const afterIdx = idx + needle.length;
        const afterOk = afterIdx >= haystack.length || !isAsciiAlphaNum(haystack.charCodeAt(afterIdx));
        if (beforeOk && afterOk) {
            return true;
        }
        searchFrom = idx + 1;
    }
    return false;
}

function isAsciiAlphaNum(code: number): boolean {
    return (
        (code >= 48 && code <= 57) || // 0-9
        (code >= 65 && code <= 90) || // A-Z
        (code >= 97 && code <= 122) // a-z
    );
}

/**
 * Neutralizes markdown syntax, XML/HTML tags, and control characters in untrusted third-party
 * text before placing it inside a home-thread observed-activity envelope so external senders
 * cannot forge markdown links, images, headings, code fences, or assistant voice.
 */
export function SanitizeObservedTextForHomeThread(raw: string | null | undefined): string {
    if (!raw) {
        return '';
    }
    const withoutLinks = stripMarkdownLinksLinear(raw);
    return withoutLinks
        .replace(/[\r\n\t]+/g, ' ')
        .replace(/[<>]/g, '')
        .replace(/[`*_~#[\]]/g, '')
        .replace(/\s{2,}/g, ' ')
        .trim();
}

/**
 * Extracts only a short machine-readable error code (e.g. Graph `error.code` or Slack `error`)
 * from an upstream HTTP error body so raw HTML/JSON bodies and PII never enter logs or job run
 * summaries (F13).
 */
export function ExtractSafeHttpErrorCode(rawBody: string | null | undefined): string | null {
    const trimmed = (rawBody ?? '').trim();
    if (!trimmed || !trimmed.startsWith('{')) {
        return null;
    }
    const parsed = SafeJSONParse<{ error?: string | { code?: string; status?: string } }>(trimmed);
    if (!parsed || typeof parsed !== 'object') {
        return null;
    }
    let candidate = '';
    if (typeof parsed.error === 'string') {
        candidate = parsed.error.trim();
    } else if (parsed.error && typeof parsed.error === 'object') {
        candidate = (parsed.error.code ?? parsed.error.status ?? '').trim();
    }
    if (!candidate || candidate.length > MAX_SAFE_ERROR_CODE_CHARS) {
        return null;
    }
    return /^[a-zA-Z0-9_.-]+$/.test(candidate) ? candidate : null;
}

/** Bounded pre-regex scan window so oversized upstream error payloads cannot cause excessive regex work (F13). */
const MAX_ERROR_SCAN_CHARS = 2000;

/**
 * Strips UUIDs (such as user IDs), email addresses, HTML tags, and control characters from error
 * text and trims to a bounded length before storing in `LastError` or job run summaries (F13).
 */
export function SanitizeWorkSurfaceErrorMessage(
    raw: string | null | undefined,
    maxChars: number = DEFAULT_SANITIZED_ERROR_MAX_CHARS
): string {
    const limit = Math.max(1, Math.floor(maxChars));
    const bounded = (raw ?? '').slice(0, Math.max(MAX_ERROR_SCAN_CHARS, limit * 4));
    const cleaned = bounded
        .replace(/[\r\n\t]+/g, ' ')
        .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi, '[redacted-id]')
        .replace(/[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/g, '[redacted-email]')
        .replace(/<[^>]*>/g, ' ')
        .replace(/\s{2,}/g, ' ')
        .trim();
    return cleaned.length > limit ? `${cleaned.slice(0, Math.max(1, limit - 3))}...` : cleaned;
}
