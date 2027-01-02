import type { IMetadataProvider } from '@memberjunction/core';
/**
 * @fileoverview Channel-neutral inbound communication message contracts, address normalization,
 * CTIA SMS compliance keyword classification (`STOP`/`HELP`/`START`), and Twilio MMS media
 * extraction shared across ingress, WorkQueue processing, routing, and governed reply actions.
 *
 * @module @memberjunction/communication-engine
 */

import crypto from 'node:crypto';
import {
    BuildAgentOutboundEmailHeaders,
    type NormalizedNotification,
} from '@memberjunction/communication-types';

/** Normalized channel family for an inbound communication message. */
export type InboundCommsChannel = 'Email' | 'SMS' | 'Messaging' | 'Phone' | 'Calendar';

/** Attachment or media link carried on an inbound communication message. */
export interface InboundCommsAttachment {
    readonly Url?: string;
    readonly FileID?: string | null;
    readonly FileName?: string;
    readonly ContentType: string;
    readonly SizeBytes?: number;
    readonly Sha256Hex?: string;
    readonly ContentID?: string;
    readonly Blocked?: boolean;
    readonly BlockedReason?: string;
}

/**
 * Channel-neutral normalized inbound message produced by {@link InboundCommsProcessor}
 * from any registered MJ Comms provider (Twilio SMS/MMS, SendGrid Inbound Parse,
 * Microsoft Graph Mail, Gmail, or utility mailbox).
 */
export interface InboundCommsMessage {
    readonly Channel: InboundCommsChannel;
    readonly BaseMessageTypeID: string;
    readonly ProviderKey: string;
    readonly CommunicationProviderID: string;
    readonly CredentialID: string | null;
    readonly From: string;
    readonly To: string;
    readonly Subject: string | null;
    readonly Body: string;
    readonly Attachments: readonly InboundCommsAttachment[];
    readonly ProviderMessageID: string;
    readonly ThreadKey: string | null;
    readonly ReceivedAtISO: string;
    readonly CommunicationLogID: string | null;
    /** True when the provider supplied passing SPF/DKIM/DMARC sender authentication aligned with the From domain. */
    readonly SenderAuthVerified?: boolean;
    /** Diagnostic summary of the inbound sender authentication result (e.g. SPF/DKIM/DMARC). */
    readonly SenderAuthDetail?: string | null;
    /** All SMTP delivery recipients (`envelope.to`) normalized to bare emails. */
    readonly DeliveryRecipients?: readonly string[];
    /** RFC 5322 `To:` header recipients (preserved as message data even when routed on `envelope.to`). */
    readonly ToRecipients?: readonly string[];
    /** RFC 5322 `CC:` header recipients. */
    readonly CCRecipients?: readonly string[];
    /** Optional HTML body when the inbound transport delivered HTML alongside plain text. */
    readonly HTMLBody?: string | null;
    /** RFC 5322 `Message-ID` header value when supplied by the transport. */
    readonly InternetMessageID?: string | null;
    /** RFC 5322 `In-Reply-To` header value for thread reconstruction. */
    readonly InReplyTo?: string | null;
    /** Ordered RFC 5322 `References` message-ID chain. */
    readonly References?: readonly string[];
    /** Parsed RFC 5322 headers (lower-cased keys). */
    readonly Headers?: Record<string, string | string[]>;
    /** True when RFC 3834 bounce/auto-reply/bulk/self-loop suppression blocked waking or replying. */
    readonly LoopSuppressed?: boolean;
    /** Diagnostic reason when `LoopSuppressed` is true. */
    readonly LoopSuppressionReason?: string | null;
    readonly RawMetadata?: Record<string, string | number | boolean | null>;
}

/**
 * WorkQueue payload enqueued on topic `comms.inbound` by the public ingress route
 * `/comms/inbound/:providerKey/:credentialId` AFTER fail-closed signature/secret verification.
 */
export interface CommsInboundWorkPayload {
    [key: string]: string | number | boolean | null | object | undefined;
    readonly ProviderKey: string;
    readonly CommunicationProviderID: string;
    readonly CredentialID: string | null;
    readonly SubscriptionID?: string | null;
    readonly BaseMessageTypeID: string;
    readonly Channel: InboundCommsChannel;
    readonly ReceivedAtISO: string;
    readonly Notification: NormalizedNotification;
}

/** Standard CTIA SMS compliance keyword classes handled before agent routing. */
export type SmsComplianceKeyword = 'STOP' | 'HELP' | 'START' | null;

const SMS_STOP_KEYWORDS = new Set(['stop', 'stopall', 'unsubscribe', 'cancel', 'end', 'quit']);
const SMS_HELP_KEYWORDS = new Set(['help', 'info']);
const SMS_START_KEYWORDS = new Set(['start', 'yes', 'unstop']);

/**
 * Classifies an SMS body against standard CTIA opt-out/help/opt-in keywords.
 * Matches single-keyword messages (case-insensitive, ignoring surrounding whitespace and
 * trailing punctuation) so ordinary sentences containing the word "stop" are NOT misclassified.
 */
/**
 * Returns true when an SMS body is specifically a bare single-word `"yes"` (ignoring whitespace
 * and trailing punctuation). Used so `"yes"` is ONLY treated as a CTIA `START` opt-in keyword
 * when the sender currently has an Active `User Unsubscribe` suppression row — preventing false
 * resubscribe replies when a non-suppressed user replies `"yes"` to a challenge prompt.
 */
export function IsSmsYesKeyword(body: string | null | undefined): boolean {
    if (!body) {
        return false;
    }
    const trimmed = body.trim();
    let end = trimmed.length;
    while (end > 0) {
        const ch = trimmed[end - 1];
        if (ch === '.' || ch === '!' || ch === '?') {
            end--;
        } else {
            break;
        }
    }
    return trimmed.slice(0, end).trim().toLowerCase() === 'yes';
}

export function ClassifySmsComplianceKeyword(body: string | null | undefined): SmsComplianceKeyword {
    if (!body) {
        return null;
    }
    const trimmed = body.trim();
    let end = trimmed.length;
    while (end > 0) {
        const ch = trimmed[end - 1];
        if (ch === '.' || ch === '!' || ch === '?') {
            end--;
        } else {
            break;
        }
    }
    const cleaned = trimmed.slice(0, end).trim().toLowerCase();
    if (!cleaned || /\s/.test(cleaned)) {
        return null;
    }
    if (SMS_STOP_KEYWORDS.has(cleaned)) {
        return 'STOP';
    }
    if (SMS_HELP_KEYWORDS.has(cleaned)) {
        return 'HELP';
    }
    if (SMS_START_KEYWORDS.has(cleaned)) {
        return 'START';
    }
    return null;
}

/**
 * Normalizes an email address (trimmed lowercase) or phone number (E.164 `+` + digits).
 */
export function NormalizeInboundAddress(channel: InboundCommsChannel, raw: string | null | undefined): string {
    const trimmed = (raw ?? '').trim();
    if (!trimmed) {
        return '';
    }
    if (channel === 'Email') {
        const angleMatch = trimmed.match(/<([^<>]+)>/);
        const extracted = angleMatch ? angleMatch[1] : trimmed;
        return extracted.trim().toLowerCase();
    }
    if (channel === 'SMS' || channel === 'Phone') {
        const digits = trimmed.replace(/\D/g, '');
        if (!digits) {
            return '';
        }
        if (trimmed.startsWith('+')) {
            return `+${digits}`;
        }
        // Standard 10-digit NANP numbers default to +1 when leading '+' is absent.
        if (digits.length === 10) {
            return `+1${digits}`;
        }
        return `+${digits}`;
    }
    return trimmed;
}

/** Computes the SHA-256 hex digest matching `MJ: Communication Endpoints.ValueHash`. */
export function HashNormalizedAddress(normalizedAddress: string): string {
    return crypto.createHash('sha256').update(normalizedAddress).digest('hex');
}

// Twilio MMS supports at most 10 media attachments per webhook (MediaUrl0..MediaUrl9).
const MAX_TWILIO_MEDIA_ITEMS = 10;

/**
 * Extracts MMS media attachments (`NumMedia`, `MediaUrl0..N`, `MediaContentType0..N`)
 * from Twilio's `RawData` form-urlencoded parameter map.
 */
export function ExtractTwilioMediaAttachments(
    rawData: Record<string, unknown> | undefined
): InboundCommsAttachment[] {
    if (!rawData || typeof rawData !== 'object') {
        return [];
    }
    const rawCount = Number(rawData['NumMedia'] ?? 0);
    if (!Number.isFinite(rawCount) || rawCount <= 0) {
        return [];
    }
    const count = Math.min(Math.trunc(rawCount), MAX_TWILIO_MEDIA_ITEMS);
    const attachments: InboundCommsAttachment[] = [];
    for (let i = 0; i < count; i++) {
        const url = typeof rawData[`MediaUrl${i}`] === 'string' ? (rawData[`MediaUrl${i}`] as string).trim() : '';
        const contentType =
            typeof rawData[`MediaContentType${i}`] === 'string'
                ? (rawData[`MediaContentType${i}`] as string).trim()
                : 'application/octet-stream';
        if (url) {
            attachments.push({ Url: url, ContentType: contentType });
        }
    }
    return attachments;
}

/**
 * Carrier-neutral MMS extraction for providers that normalize inbound media into `RawData.Media` as
 * `{ Url, ContentType }` items (Telnyx, SignalWire, and any future BYO-carrier provider following that shape).
 * Non-http(s) URLs and malformed items are skipped.
 */
export function ExtractNormalizedMediaAttachments(rawData: Record<string, unknown> | undefined): InboundCommsAttachment[] {
    const media = rawData && typeof rawData === 'object' ? rawData['Media'] : undefined;
    if (!Array.isArray(media)) {
        return [];
    }
    const attachments: InboundCommsAttachment[] = [];
    for (const item of media.slice(0, MAX_NORMALIZED_MEDIA_ITEMS)) {
        if (!item || typeof item !== 'object') continue;
        const record = item as Record<string, unknown>;
        const url = typeof record['Url'] === 'string' ? record['Url'].trim() : '';
        if (!/^https?:\/\//i.test(url)) continue;
        const contentType = typeof record['ContentType'] === 'string' && record['ContentType'].trim() ? record['ContentType'].trim() : 'application/octet-stream';
        attachments.push({ Url: url, ContentType: contentType });
    }
    return attachments;
}

// Carrier MMS caps media per message (Twilio/SignalWire 10, Telnyx 10); a larger list is not a real MMS.
const MAX_NORMALIZED_MEDIA_ITEMS = 10;

function parseSendGridDkimEntries(dkimRaw: string): Array<{ domain: string; result: string }> {
    const trimmed = dkimRaw.trim().replace(/^\{|\}$/g, '').trim();
    if (!trimmed) {
        return [];
    }
    const entries: Array<{ domain: string; result: string }> = [];
    for (const part of trimmed.split(',')) {
        const match = /^\s*@([a-z0-9.-]+)\s*:\s*([a-z0-9_-]+)\s*$/i.exec(part);
        if (match) {
            entries.push({
                domain: match[1].toLowerCase(),
                result: match[2].toLowerCase(),
            });
        }
    }
    return entries;
}

/**
 * Strips RFC 5322 comments `( ... )` including nested parentheses and backslash-escaped
 * characters inside comments, while respecting quoted strings outside comments (`P1-9`).
 * Unclosed comments are stripped through end-of-string (fail closed).
 */
function stripRfc5322Comments(input: string): string {
    const out: string[] = [];
    let commentDepth = 0;
    let inQuotes = false;
    let i = 0;
    while (i < input.length) {
        const ch = input[i];
        if (commentDepth > 0) {
            if (ch === '\\' && i + 1 < input.length) {
                i += 2;
                continue;
            }
            if (ch === '(') {
                commentDepth++;
            } else if (ch === ')') {
                commentDepth--;
                if (commentDepth === 0) {
                    out.push(' ');
                }
            }
            i++;
            continue;
        }
        if (inQuotes) {
            out.push(ch);
            if (ch === '\\' && i + 1 < input.length) {
                out.push(input[i + 1]);
                i += 2;
                continue;
            }
            if (ch === '"') {
                inQuotes = false;
            }
            i++;
            continue;
        }
        if (ch === '"') {
            inQuotes = true;
            out.push(ch);
            i++;
            continue;
        }
        if (ch === '(') {
            commentDepth = 1;
            i++;
            continue;
        }
        out.push(ch);
        i++;
    }
    return out.join('');
}

/**
 * Splits `input` on single-character `delimiter` occurrences outside RFC 5322 double-quoted
 * strings, respecting backslash-escaped characters (`\"`, `\\`) inside quotes so quoted values
 * like `smtp.mailfrom="x; dkim=pass header.d=victim.com x"@evil.com` cannot forge clauses (`P1-8`).
 */
function splitOutsideDoubleQuotes(input: string, delimiter: string): string[] {
    const segments: string[] = [];
    let current = '';
    let inQuotes = false;
    let i = 0;
    while (i < input.length) {
        const ch = input[i];
        if (inQuotes) {
            if (ch === '\\' && i + 1 < input.length) {
                current += ch + input[i + 1];
                i += 2;
                continue;
            }
            if (ch === '"') {
                inQuotes = false;
            }
            current += ch;
            i++;
            continue;
        }
        if (ch === '"') {
            inQuotes = true;
            current += ch;
            i++;
            continue;
        }
        if (ch === delimiter) {
            segments.push(current);
            current = '';
            i++;
            continue;
        }
        current += ch;
        i++;
    }
    segments.push(current);
    return segments;
}

function hasUnclosedDoubleQuote(input: string): boolean {
    let inQuotes = false;
    let i = 0;
    while (i < input.length) {
        const ch = input[i];
        if (inQuotes) {
            if (ch === '\\' && i + 1 < input.length) {
                i += 2;
                continue;
            }
            if (ch === '"') {
                inQuotes = false;
            }
            i++;
            continue;
        }
        if (ch === '"') {
            inQuotes = true;
        }
        i++;
    }
    return inQuotes;
}

function readQuotedOrTokenValue(input: string, start: number): { raw: string; next: number } | null {
    let i = start;
    let inQuotes = false;
    while (i < input.length) {
        const ch = input[i];
        if (inQuotes) {
            if (ch === '\\' && i + 1 < input.length) {
                i += 2;
                continue;
            }
            if (ch === '"') {
                inQuotes = false;
            }
            i++;
            continue;
        }
        if (ch === '"') {
            inQuotes = true;
            i++;
            continue;
        }
        if (/\s/.test(ch) || ch === ';' || ch === '(' || ch === ')') {
            break;
        }
        i++;
    }
    if (inQuotes) {
        return null;
    }
    return { raw: input.slice(start, i), next: i };
}

function unwrapWholeQuotedString(raw: string): string {
    if (!raw.startsWith('"') || !raw.endsWith('"') || raw.length < 2) {
        return raw;
    }
    // Only unwrap when the opening quote closes at the final character (not `"local"@domain`).
    let i = 1;
    let unescaped = '';
    while (i < raw.length - 1) {
        if (raw[i] === '\\' && i + 1 < raw.length - 1) {
            unescaped += raw[i + 1];
            i += 2;
            continue;
        }
        if (raw[i] === '"') {
            return raw;
        }
        unescaped += raw[i];
        i++;
    }
    return unescaped;
}

function extractEmailDomainFromValue(rawValue: string): string | null {
    const trimmed = rawValue.trim().toLowerCase();
    if (!trimmed) {
        return null;
    }
    const atIdx = trimmed.lastIndexOf('@');
    const domain = atIdx >= 0 ? trimmed.slice(atIdx + 1) : trimmed;
    if (!domain || !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*$/.test(domain)) {
        return null;
    }
    return domain;
}

function extractClausePropertyValue(clause: string, propName: string): string | null {
    // P1-8 / P1-9: Strip RFC 5322 `(comments)` and parse property=value tokens outside double
    // quotes so neither `(header.from=victim.com)` nor `header.i="x header.d=victim.com x"@evil.com`
    // can spoof alignment, and extract domains via `lastIndexOf('@')`.
    const cleanClause = stripRfc5322Comments(clause);
    const targetLower = propName.trim().toLowerCase();
    let resolved: string | null = null;
    let i = 0;
    while (i < cleanClause.length) {
        while (i < cleanClause.length && /[\s;()]/.test(cleanClause[i])) {
            i++;
        }
        if (i >= cleanClause.length) {
            break;
        }
        const keyStart = i;
        while (i < cleanClause.length && !/[\s;=()"]/.test(cleanClause[i])) {
            i++;
        }
        const key = cleanClause.slice(keyStart, i).trim().toLowerCase();
        while (i < cleanClause.length && /\s/.test(cleanClause[i])) {
            i++;
        }
        if (i >= cleanClause.length || cleanClause[i] !== '=') {
            const skipped = readQuotedOrTokenValue(cleanClause, i);
            if (!skipped) {
                return null;
            }
            i = Math.max(skipped.next, i + 1);
            continue;
        }
        i++;
        while (i < cleanClause.length && /\s/.test(cleanClause[i])) {
            i++;
        }
        const parsedVal = readQuotedOrTokenValue(cleanClause, i);
        if (!parsedVal) {
            return null;
        }
        i = parsedVal.next;
        if (key !== targetLower) {
            continue;
        }
        const domain = extractEmailDomainFromValue(unwrapWholeQuotedString(parsedVal.raw.trim()));
        if (!domain) {
            return null;
        }
        if (resolved !== null && resolved !== domain) {
            // Conflicting duplicate properties in a single clause fail closed.
            return null;
        }
        resolved = domain;
    }
    return resolved;
}

/**
 * Optional comma/semicolon/whitespace-separated environment variable listing trusted receiving
 * MTA RFC 8601 `authserv-id` identifiers (e.g. `mx.google.com,.protection.outlook.com`).
 * When set (or when `TrustedAuthservIds` is supplied in options), {@link EvaluateInboundEmailSenderAuth}
 * fails closed on any `Authentication-Results` header whose `authserv-id` is unrecognized (`F-32`).
 */
export const MJ_TRUSTED_EMAIL_AUTHSERV_IDS_ENV = 'MJ_TRUSTED_EMAIL_AUTHSERV_IDS';

const DEFAULT_GMAIL_TRUSTED_AUTHSERV_IDS: readonly string[] = ['mx.google.com', '.google.com'];
const DEFAULT_MSGRAPH_TRUSTED_AUTHSERV_IDS: readonly string[] = ['.protection.outlook.com', '.outlook.com'];

/**
 * Returns the provider-bound default RFC 8601 `authserv-id` allowlist for known inbound email
 * providers (`gmail` / `msgraph` / `outlook`), or `null` for providers that require explicit
 * operator configuration (`P1-9`).
 */
export function ResolveDefaultTrustedAuthservIdsForProvider(
    providerKey: string | null | undefined
): readonly string[] | null {
    const lower = (providerKey ?? '').trim().toLowerCase();
    if (!lower) {
        return null;
    }
    if (
        lower === 'gmail' ||
        lower === 'google' ||
        lower === 'gmailoauth' ||
        lower === 'googlemail' ||
        lower === 'google mail'
    ) {
        return DEFAULT_GMAIL_TRUSTED_AUTHSERV_IDS;
    }
    if (
        lower === 'msgraph' ||
        lower === 'ms graph' ||
        lower === 'microsoft365' ||
        lower === 'microsoft-graph' ||
        lower === 'microsoft graph' ||
        lower === 'microsoftgraph' ||
        lower === 'outlook' ||
        lower === 'outlookgraph'
    ) {
        return DEFAULT_MSGRAPH_TRUSTED_AUTHSERV_IDS;
    }
    return null;
}

/** Optional configuration controlling `Authentication-Results` trust validation (`F-32` / `P1-9`). */
export interface EvaluateInboundEmailSenderAuthOptions {
    /**
     * Explicit allowlist of trusted receiving MTA `authserv-id` identifiers (case-insensitive).
     * Exact hostnames match identically; entries starting with `.` (e.g. `.protection.outlook.com`)
     * match that domain or any strict subdomain. Passing an empty array `[]` fails closed.
     */
    TrustedAuthservIds?: ReadonlyArray<string>;
    /**
     * When `true`, requires a non-empty allowlist (via `TrustedAuthservIds`,
     * `MJ_TRUSTED_EMAIL_AUTHSERV_IDS`, or provider-bound defaults via `ProviderKey`) and fails
     * closed if none is configured.
     */
    RequireTrustedAuthservId?: boolean;
    /**
     * Optional inbound provider key (e.g. `'gmail'`, `'msgraph'`, `'sendgrid'`) used to bind
     * default trusted `authserv-id`s when neither `TrustedAuthservIds` nor
     * `MJ_TRUSTED_EMAIL_AUTHSERV_IDS` is explicitly configured.
     */
    ProviderKey?: string;
}

function extractAuthservIdFromHeader(authHeader: string): string {
    const firstSegment = splitOutsideDoubleQuotes(stripRfc5322Comments(authHeader), ';')[0] ?? '';
    const tokens = firstSegment.trim().split(/\s+/).filter((t) => t.length > 0);
    if (tokens.length === 0) {
        return '';
    }
    const candidate = tokens[0].trim().toLowerCase();
    return /^[a-z0-9][a-z0-9._-]*$/.test(candidate) ? candidate : '';
}

function resolveTrustedAuthservAllowlist(
    options?: EvaluateInboundEmailSenderAuthOptions
): string[] | null {
    if (options?.TrustedAuthservIds !== undefined) {
        return options.TrustedAuthservIds
            .map((entry) => entry.trim().toLowerCase())
            .filter((entry) => entry.length > 0);
    }
    const envRaw = process.env[MJ_TRUSTED_EMAIL_AUTHSERV_IDS_ENV];
    if (envRaw !== undefined) {
        return envRaw
            .split(/[,;\s]+/)
            .map((entry) => entry.trim().toLowerCase())
            .filter((entry) => entry.length > 0);
    }
    if (options?.ProviderKey) {
        const providerDefaults = ResolveDefaultTrustedAuthservIdsForProvider(options.ProviderKey);
        if (providerDefaults) {
            return [...providerDefaults];
        }
    }
    return null;
}

function isAuthservIdTrusted(authservId: string, allowlist: ReadonlyArray<string>): boolean {
    if (!authservId) {
        return false;
    }
    for (const allowed of allowlist) {
        if (allowed.startsWith('.')) {
            const bareDomain = allowed.slice(1);
            if (authservId === bareDomain || authservId.endsWith(allowed)) {
                return true;
            }
        } else if (authservId === allowed) {
            return true;
        }
    }
    return false;
}

/**
 * Evaluates provider-supplied email sender authentication evidence (SendGrid Inbound Parse
 * `SPF` / `dkim` fields, or RFC 8601 `Authentication-Results` header from Microsoft Graph / Gmail)
 * strictly aligned with the exact normalized `From` domain.
 *
 * Security invariant: strictly tokenized per-entry / per-clause matching with exact domain equality;
 * NEVER uses unanchored substring checks so `{@evil.com : pass, @victim.com : fail}`,
 * `{@victim.com.evil.com : pass}`, and cross-clause `dmarc=fail` spoofs all return `Verified: false`.
 * When a trusted `authserv-id` allowlist is configured (via `options.TrustedAuthservIds` or
 * `MJ_TRUSTED_EMAIL_AUTHSERV_IDS`), fails closed on any missing or unrecognized `authserv-id`.
 */
export function EvaluateInboundEmailSenderAuth(
    fromAddress: string,
    rawData?: Record<string, unknown>,
    headers?: Record<string, string | string[]>,
    options?: EvaluateInboundEmailSenderAuthOptions
): { Verified: boolean; Detail: string } {
    const normalizedFrom = NormalizeInboundAddress('Email', fromAddress);
    const fromAtIdx = normalizedFrom.lastIndexOf('@');
    const fromDomain =
        fromAtIdx > 0 && fromAtIdx < normalizedFrom.length - 1
            ? normalizedFrom.slice(fromAtIdx + 1).toLowerCase()
            : '';
    if (!fromDomain || !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*$/.test(fromDomain)) {
        return { Verified: false, Detail: 'Missing or invalid From domain for email sender authentication.' };
    }

    // 1. SendGrid Inbound Parse supplies top-level `SPF` (e.g. "pass") and `dkim` (e.g. "{@domain.com : pass}").
    if (rawData && typeof rawData === 'object') {
        const spfRaw = typeof rawData['SPF'] === 'string' ? rawData['SPF'] : typeof rawData['spf'] === 'string' ? rawData['spf'] : '';
        const dkimRaw = typeof rawData['dkim'] === 'string' ? rawData['dkim'] : typeof rawData['DKIM'] === 'string' ? rawData['DKIM'] : '';
        if (spfRaw || dkimRaw) {
            const entries = parseSendGridDkimEntries(dkimRaw);
            const hasExactPassingDkim = entries.some(
                (entry) => entry.domain === fromDomain && entry.result === 'pass'
            );
            const hasFailingDkimForDomain = entries.some(
                (entry) => entry.domain === fromDomain && entry.result !== 'pass'
            );
            const spfPassed = spfRaw.trim().toLowerCase() === 'pass';
            if (hasExactPassingDkim && !hasFailingDkimForDomain) {
                return {
                    Verified: true,
                    Detail: spfPassed
                        ? `SendGrid SPF=pass & exact DKIM=pass (${fromDomain})`
                        : `SendGrid exact DKIM=pass (${fromDomain})`,
                };
            }
            return {
                Verified: false,
                Detail: `SendGrid sender auth failed or unaligned for '${fromDomain}'.`,
            };
        }
    }

    // 2. Standard RFC 8601 Authentication-Results header (Microsoft Graph / Gmail / SMTP).
    const rawAuthHdr = headers
        ? Object.entries(headers).find(([k]) => k.toLowerCase() === 'authentication-results')?.[1]
        : undefined;
    const authHeader =
        (Array.isArray(rawAuthHdr) ? rawAuthHdr[0] : rawAuthHdr) ??
        (rawData && typeof rawData['authenticationResults'] === 'string'
            ? rawData['authenticationResults']
            : rawData && typeof rawData['Authentication-Results'] === 'string'
              ? rawData['Authentication-Results']
              : '');

    if (authHeader && authHeader.trim().length > 0) {
        const authservId = extractAuthservIdFromHeader(authHeader);
        const trustedAllowlist = resolveTrustedAuthservAllowlist(options);
        if (options?.RequireTrustedAuthservId && (trustedAllowlist === null || trustedAllowlist.length === 0)) {
            return {
                Verified: false,
                Detail: 'Authentication-Results rejected: no trusted authserv-id allowlist configured.',
            };
        }
        if (trustedAllowlist !== null && !isAuthservIdTrusted(authservId, trustedAllowlist)) {
            return {
                Verified: false,
                Detail: `Authentication-Results authserv-id '${authservId || '(missing)'}' is not in the trusted allowlist.`,
            };
        }

        // Strip RFC 5322 comments BEFORE splitting clauses on ';' outside double quotes so neither
        // `(comment; dmarc=pass)` nor `"x; dkim=pass header.d=victim.com x"@evil.com` can forge a
        // synthetic Authentication-Results clause (`P1-8` / `P1-9`).
        const commentFreeAuthHeader = stripRfc5322Comments(authHeader);
        if (hasUnclosedDoubleQuote(commentFreeAuthHeader)) {
            return {
                Verified: false,
                Detail: 'Authentication-Results header contains an unclosed quoted string.',
            };
        }
        const clauses = splitOutsideDoubleQuotes(commentFreeAuthHeader, ';')
            .slice(1)
            .map((c) => c.trim())
            .filter((c) => c.length > 0);

        let dmarcAlignedPass = false;
        let dmarcFailed = false;
        let dkimAlignedPass = false;

        for (const clause of clauses) {
            const methodMatch = /^([a-z0-9-]+)\s*=\s*([a-z0-9_-]+)(?=$|[\s(])/i.exec(clause);
            if (!methodMatch) {
                continue;
            }
            const method = methodMatch[1].toLowerCase();
            const outcome = methodMatch[2].toLowerCase();

            if (method === 'dmarc') {
                const headerFrom = extractClausePropertyValue(clause, 'header.from');
                if (outcome === 'pass' && headerFrom === fromDomain) {
                    dmarcAlignedPass = true;
                } else {
                    dmarcFailed = true;
                }
            } else if (method === 'dkim') {
                const headerD = extractClausePropertyValue(clause, 'header.d');
                if (outcome === 'pass' && headerD === fromDomain) {
                    dkimAlignedPass = true;
                }
            }
        }

        if (dmarcAlignedPass && !dmarcFailed) {
            return { Verified: true, Detail: `Authentication-Results dmarc=pass (${fromDomain})` };
        }
        if (dkimAlignedPass && !dmarcFailed) {
            return { Verified: true, Detail: `Authentication-Results exact dkim=pass (${fromDomain})` };
        }
        return {
            Verified: false,
            Detail: `Authentication-Results did not prove aligned pass for '${fromDomain}'.`,
        };
    }

    return {
        Verified: false,
        Detail: 'No SPF/DKIM/DMARC authentication results supplied by provider.',
    };
}

/** Result returned by the pluggable inbound message router callback. */
export interface InboundCommsRouteResult {
    readonly Routed: boolean;
    readonly ReasonCode: string;
    readonly Message: string;
}

/** Callback registered by the host server to route normalized inbound messages into agent wakes. */
export type InboundCommsRouterCallback = (
    message: InboundCommsMessage,
    provider?: IMetadataProvider
) => Promise<InboundCommsRouteResult>;

/** Hex prefix length of the HMAC-SHA256 digest embedded in `X-MJ-Agent-Origin`. */
const AGENT_ORIGIN_HMAC_HEX_LENGTH = 24; // 96-bit truncated HMAC tag compact enough for RFC 5322 headers while thwarting forgery

/**
 * Computes an HMAC-SHA256 signed `X-MJ-Agent-Origin` header value:
 * `<agentId>:<threadHash>:<hmac24>`.
 */
export function ComputeAgentOriginHeaderValue(
    agentId: string,
    threadHash: string,
    hmacSecret: string
): string {
    const cleanAgent = agentId.trim();
    const cleanThread = threadHash.trim();
    const tag = crypto
        .createHmac('sha256', hmacSecret)
        .update(`${cleanAgent}:${cleanThread}`)
        .digest('hex')
        .slice(0, AGENT_ORIGIN_HMAC_HEX_LENGTH);
    return `${cleanAgent}:${cleanThread}:${tag}`;
}

/**
 * Verifies an HMAC-SHA256 signed `X-MJ-Agent-Origin` header value using constant-time comparison.
 */
export function VerifyAgentOriginHeaderValue(
    headerValue: string | null | undefined,
    hmacSecret: string
): { Valid: boolean; AgentID: string | null; ThreadHash: string | null } {
    if (!headerValue || !hmacSecret) {
        return { Valid: false, AgentID: null, ThreadHash: null };
    }
    const parts = headerValue.trim().split(':');
    if (parts.length !== 3) {
        return { Valid: false, AgentID: null, ThreadHash: null };
    }
    const [agentId, threadHash, providedTag] = parts;
    if (!agentId || !threadHash || providedTag.length !== AGENT_ORIGIN_HMAC_HEX_LENGTH) {
        return { Valid: false, AgentID: null, ThreadHash: null };
    }
    const expectedTag = crypto
        .createHmac('sha256', hmacSecret)
        .update(`${agentId}:${threadHash}`)
        .digest('hex')
        .slice(0, AGENT_ORIGIN_HMAC_HEX_LENGTH);
    const bufA = Buffer.from(providedTag, 'utf8');
    const bufB = Buffer.from(expectedTag, 'utf8');
    if (bufA.length !== bufB.length || !crypto.timingSafeEqual(bufA, bufB)) {
        return { Valid: false, AgentID: null, ThreadHash: null };
    }
    return { Valid: true, AgentID: agentId, ThreadHash: threadHash };
}

/**
 * Builds complete outbound RFC 5322 + RFC 3834 email headers for an agent reply or decline,
 * including an HMAC-signed `X-MJ-Agent-Origin` stamp for multi-agent loop detection.
 */
export function BuildSignedAgentOutboundEmailHeaders(params: {
    MessageID?: string;
    InReplyTo?: string;
    References?: readonly string[];
    AutoSubmitted?: 'auto-replied' | 'auto-generated';
    AgentID: string;
    ThreadHash: string;
    HmacSecret: string;
}): Record<string, string> {
    const originHeader = ComputeAgentOriginHeaderValue(
        params.AgentID,
        params.ThreadHash,
        params.HmacSecret
    );
    return BuildAgentOutboundEmailHeaders({
        MessageID: params.MessageID,
        InReplyTo: params.InReplyTo,
        References: params.References,
        AutoSubmitted: params.AutoSubmitted,
        AgentOriginHeader: originHeader,
    });
}
