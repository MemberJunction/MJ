/**
 * Pure, browser-safe RFC 5322 header parsing, email threading extraction,
 * RFC 3834 automated/loop-mail suppression evaluation, and URL credential
 * scrubbing utilities for MemberJunction Communication providers.
 *
 * @module EmailHeaders
 */

import { ParseEmailAddressList } from './AddressUtils';

/** Parsed email threading headers extracted from RFC 5322 header blocks. */
export interface ParsedEmailThreadingHeaders {
    /** Canonical `Message-ID` header value (e.g. `<abc@example.com>`). */
    InternetMessageID?: string;
    /** Canonical `In-Reply-To` header value. */
    InReplyTo?: string;
    /** Ordered list of message IDs parsed from `References`. */
    References: string[];
}

/** Input to deterministic RFC 3834 loop and automated-mail suppression evaluation. */
export interface InboundLoopSuppressionInput {
    /** Parsed RFC 5322 headers (keys case-insensitive; values may be string or string[]). */
    Headers?: Record<string, string | string[]>;
    /** Normalized or raw sender email address (`From:` header). */
    FromAddress?: string;
    /** Delivery recipient address(es) (`envelope.to` or target agent address). */
    RecipientAddresses?: readonly string[];
    /** Raw SMTP `envelope.from` value when provided by the inbound transport. */
    EnvelopeFrom?: string;
}

/** Outcome of evaluating whether an inbound email must be suppressed from waking or replying. */
export interface InboundLoopSuppressionResult {
    /** True when the message is automated, a bounce, bulk/list mail, or a self-send loop. */
    Suppressed: boolean;
    /** Human-readable diagnostic reason when Suppressed is true. */
    Reason: string | null;
}

/** Parameters for constructing standardized outbound email headers for agent replies/declines. */
export interface AgentOutboundEmailHeaderParams {
    /** Optional explicit Message-ID; omitted if left to transport. */
    MessageID?: string;
    /** Parent Message-ID for reply threading. */
    InReplyTo?: string;
    /** Thread reference chain (oldest to newest). */
    References?: readonly string[];
    /** RFC 3834 Auto-Submitted header value (defaults to `auto-replied`). */
    AutoSubmitted?: 'auto-replied' | 'auto-generated';
    /** Optional pre-signed `X-MJ-Agent-Origin` header value. */
    AgentOriginHeader?: string;
}

/** RFC 3834 Precedence header tokens that identify automated, bulk, or mailing-list traffic. */
const SUPPRESSED_PRECEDENCE_VALUES: ReadonlySet<string> = new Set([
    'bulk',
    'junk',
    'list',
    'auto_reply',
    'auto-reply',
]);

/** Local-part patterns for automated system / no-reply senders that must never receive replies. */
const AUTOMATED_SENDER_LOCAL_PART_RE =
    /^(?:no-?reply|do-?not-?reply|mailer-daemon|postmaster|bounces?|auto-?reply|notifications?)$/i;

/** RFC 5322 Message-ID angle-bracket token matcher. */
const MESSAGE_ID_TOKEN_RE = /<[^<>\s]+>/g;

/** Header name validation pattern (RFC 5322 field-name printable US-ASCII except colon). */
const HEADER_NAME_RE = /^([!-9;-~]+)\s*:\s*(.*)$/;

/** Forbidden object keys guarded against prototype pollution when constructing header maps. */
const FORBIDDEN_HEADER_KEYS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);

/**
 * Parses a raw RFC 5322 header block (as posted in SendGrid Inbound Parse `headers`)
 * into a lower-cased map of header name to ordered list of unfolded header values.
 *
 * Handles both CRLF and LF line endings, RFC 5322 folded continuation lines (`\r\n[ \t]+`),
 * and repeated headers (e.g. multiple `Received` or `Authentication-Results` lines).
 */
export function ParseRfc5322Headers(rawHeaders: string | null | undefined): Record<string, string[]> {
    if (!rawHeaders || !rawHeaders.trim()) {
        return {};
    }

    const lines = rawHeaders.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
    const unfolded = unfoldHeaderLines(lines);
    const result: Record<string, string[]> = {};

    for (const line of unfolded) {
        const match = HEADER_NAME_RE.exec(line);
        if (!match) {
            continue;
        }
        const key = match[1].toLowerCase();
        if (FORBIDDEN_HEADER_KEYS.has(key)) {
            continue;
        }
        const value = match[2].trim();
        if (!Object.prototype.hasOwnProperty.call(result, key)) {
            result[key] = [value];
        } else {
            result[key].push(value);
        }
    }

    return result;
}

/**
 * Unfolds RFC 5322 continuation lines (lines beginning with SP or HTAB) onto the preceding header line.
 */
function unfoldHeaderLines(lines: readonly string[]): string[] {
    const unfolded: string[] = [];
    for (const rawLine of lines) {
        if (rawLine.length === 0) {
            break; // Blank line marks the end of the RFC 5322 header section
        }
        if ((rawLine[0] === ' ' || rawLine[0] === '\t') && unfolded.length > 0) {
            const continuation = rawLine.trim();
            if (continuation.length > 0) {
                unfolded[unfolded.length - 1] = `${unfolded[unfolded.length - 1]} ${continuation}`;
            }
        } else {
            unfolded.push(rawLine);
        }
    }
    return unfolded;
}

/**
 * Flattens a parsed header map into `Record<string, string | string[]>` preserving repeated headers
 * as arrays and single-occurrence headers as scalar strings.
 */
export function CompactParsedHeaders(parsed: Record<string, string[]>): Record<string, string | string[]> {
    const compact: Record<string, string | string[]> = {};
    for (const [key, values] of Object.entries(parsed)) {
        if (FORBIDDEN_HEADER_KEYS.has(key) || values.length === 0) {
            continue;
        }
        compact[key] = values.length === 1 ? values[0] : [...values];
    }
    return compact;
}

/**
 * Extracts `InternetMessageID` (`Message-ID`), `InReplyTo` (`In-Reply-To`), and
 * deduplicated `References` tokens from parsed RFC 5322 headers.
 */
export function ExtractEmailThreadingHeaders(
    headers: Record<string, string | string[]> | null | undefined
): ParsedEmailThreadingHeaders {
    if (!headers) {
        return { References: [] };
    }
    const rawMessageId = getFirstHeaderValue(headers, 'message-id');
    const rawInReplyTo = getFirstHeaderValue(headers, 'in-reply-to');
    const rawReferences = getAllHeaderValues(headers, 'references');

    const internetMessageID = extractFirstMessageIdToken(rawMessageId);
    const inReplyTo = extractFirstMessageIdToken(rawInReplyTo);
    const references: string[] = [];
    const seen = new Set<string>();

    for (const refLine of rawReferences) {
        const tokens = refLine.match(MESSAGE_ID_TOKEN_RE) ?? [];
        for (const token of tokens) {
            if (!seen.has(token)) {
                seen.add(token);
                references.push(token);
            }
        }
    }

    return {
        ...(internetMessageID ? { InternetMessageID: internetMessageID } : {}),
        ...(inReplyTo ? { InReplyTo: inReplyTo } : {}),
        References: references,
    };
}

/**
 * Deterministically evaluates RFC 3834 auto-reply, bounce/DSN, bulk/mailing-list,
 * automated-sender, and self-send loop indicators.
 *
 * When `Suppressed` is true, inbound processors must store the message without waking
 * an agent or sending any automated reply / polite decline.
 */
export function EvaluateInboundLoopSuppression(
    input: InboundLoopSuppressionInput
): InboundLoopSuppressionResult {
    const bounceReason = checkBounceIndicators(input);
    if (bounceReason) {
        return { Suppressed: true, Reason: bounceReason };
    }

    const headerReason = checkAutomatedHeaders(input.Headers);
    if (headerReason) {
        return { Suppressed: true, Reason: headerReason };
    }

    const senderReason = checkSenderLoopIndicators(input.FromAddress, input.RecipientAddresses);
    if (senderReason) {
        return { Suppressed: true, Reason: senderReason };
    }

    return { Suppressed: false, Reason: null };
}

function checkBounceIndicators(input: InboundLoopSuppressionInput): string | null {
    if (typeof input.EnvelopeFrom === 'string') {
        const trimmedEnv = input.EnvelopeFrom.trim();
        if (trimmedEnv === '' || trimmedEnv === '<>') {
            return 'Suppressed empty SMTP envelope sender (bounce/DSN).';
        }
    }
    const returnPaths = getAllHeaderValues(input.Headers, 'return-path');
    for (const rp of returnPaths) {
        const trimmed = rp.trim();
        if (trimmed === '' || trimmed === '<>') {
            return 'Suppressed Return-Path: <> bounce/DSN message.';
        }
    }
    return null;
}

function checkAutomatedHeaders(
    headers: Record<string, string | string[]> | undefined
): string | null {
    if (!headers) {
        return null;
    }

    for (const val of getAllHeaderValues(headers, 'auto-submitted')) {
        const normalized = val.trim().toLowerCase().split(';')[0].trim();
        if (normalized && normalized !== 'no') {
            return `Suppressed RFC 3834 Auto-Submitted header (${normalized}).`;
        }
    }

    for (const val of getAllHeaderValues(headers, 'precedence')) {
        const normalized = val.trim().toLowerCase();
        if (SUPPRESSED_PRECEDENCE_VALUES.has(normalized)) {
            return `Suppressed Precedence header (${normalized}).`;
        }
    }

    if (getAllHeaderValues(headers, 'list-unsubscribe').some((v) => v.trim().length > 0)) {
        return 'Suppressed mailing-list message (List-Unsubscribe present).';
    }
    if (getAllHeaderValues(headers, 'list-id').some((v) => v.trim().length > 0)) {
        return 'Suppressed mailing-list message (List-Id present).';
    }
    if (getAllHeaderValues(headers, 'x-autoreply').some((v) => v.trim().length > 0)) {
        return 'Suppressed automated message (X-Autoreply present).';
    }
    if (getAllHeaderValues(headers, 'x-autorespond').some((v) => v.trim().length > 0)) {
        return 'Suppressed automated message (X-Autorespond present).';
    }
    if (getAllHeaderValues(headers, 'x-auto-response-suppress').some((v) => v.trim().length > 0)) {
        return 'Suppressed automated message (X-Auto-Response-Suppress present).';
    }

    return null;
}

function checkSenderLoopIndicators(
    fromAddress: string | undefined,
    recipientAddresses: readonly string[] | undefined
): string | null {
    const bareFrom = extractBareLowerEmail(fromAddress);
    if (!bareFrom) {
        return null;
    }
    const localPart = bareFrom.split('@')[0] ?? '';
    if (AUTOMATED_SENDER_LOCAL_PART_RE.test(localPart)) {
        return `Suppressed automated sender address (${bareFrom}).`;
    }

    if (recipientAddresses && recipientAddresses.length > 0) {
        for (const rcpt of recipientAddresses) {
            const bareRcpt = extractBareLowerEmail(rcpt);
            if (bareRcpt && bareRcpt === bareFrom) {
                return `Suppressed self-addressed loop message (${bareFrom}).`;
            }
        }
    }

    return null;
}

/**
 * Builds standard RFC 5322 / RFC 3834 outbound headers for agent-sent email replies and declines,
 * preventing auto-responder storms and preserving thread continuity across mail clients.
 */
export function BuildAgentOutboundEmailHeaders(
    params: AgentOutboundEmailHeaderParams
): Record<string, string> {
    const headers: Record<string, string> = {
        'Auto-Submitted': params.AutoSubmitted ?? 'auto-replied',
        'X-Auto-Response-Suppress': 'All',
    };

    if (params.MessageID?.trim()) {
        headers['Message-ID'] = ensureAngleBracketMessageId(params.MessageID.trim());
    }
    if (params.InReplyTo?.trim()) {
        headers['In-Reply-To'] = ensureAngleBracketMessageId(params.InReplyTo.trim());
    }
    if (params.References && params.References.length > 0) {
        const cleanedRefs = params.References
            .map((r) => r.trim())
            .filter((r) => r.length > 0)
            .map(ensureAngleBracketMessageId);
        if (cleanedRefs.length > 0) {
            headers['References'] = cleanedRefs.join(' ');
        }
    }
    if (params.AgentOriginHeader?.trim()) {
        headers['X-MJ-Agent-Origin'] = params.AgentOriginHeader.trim();
    }

    return headers;
}

/**
 * Removes embedded URL userinfo (`username:password@`) from any HTTP(S) URL so webhook
 * shared secrets are never written to logs, error messages, diagnostics, or database rows.
 * Also scrubs any inline `https://user:pass@host` occurrences embedded inside arbitrary error text.
 */
export function ScrubUrlCredentials(input: string): string {
    if (!input) {
        return input;
    }
    if (/^https?:\/\/\S+$/i.test(input.trim())) {
        return stripSingleUrlUserinfo(input.trim());
    }
    return input.replace(/https?:\/\/[^\s"'<>]+/gi, (match) => stripSingleUrlUserinfo(match));
}

function stripSingleUrlUserinfo(rawUrl: string): string {
    try {
        const parsed = new URL(rawUrl);
        if (!parsed.username && !parsed.password) {
            return rawUrl;
        }
        parsed.username = '';
        parsed.password = '';
        return parsed.toString();
    } catch {
        const schemeIdx = rawUrl.indexOf('://');
        if (schemeIdx < 0) {
            return rawUrl;
        }
        const afterScheme = rawUrl.slice(schemeIdx + 3);
        const slashIdx = afterScheme.indexOf('/');
        const authority = slashIdx >= 0 ? afterScheme.slice(0, slashIdx) : afterScheme;
        const atIdx = authority.lastIndexOf('@');
        if (atIdx < 0) {
            return rawUrl;
        }
        const rest = slashIdx >= 0 ? afterScheme.slice(slashIdx) : '';
        return `${rawUrl.slice(0, schemeIdx + 3)}${authority.slice(atIdx + 1)}${rest}`;
    }
}

function getAllHeaderValues(
    headers: Record<string, string | string[]> | undefined,
    targetKey: string
): string[] {
    if (!headers) {
        return [];
    }
    const lowerTarget = targetKey.toLowerCase();
    const out: string[] = [];
    for (const [k, v] of Object.entries(headers)) {
        if (k.toLowerCase() !== lowerTarget) {
            continue;
        }
        if (Array.isArray(v)) {
            out.push(...v);
        } else if (typeof v === 'string') {
            out.push(v);
        }
    }
    return out;
}

function getFirstHeaderValue(
    headers: Record<string, string | string[]> | undefined,
    targetKey: string
): string | undefined {
    const vals = getAllHeaderValues(headers, targetKey);
    return vals.length > 0 ? vals[0] : undefined;
}

function extractFirstMessageIdToken(raw: string | undefined): string | undefined {
    if (!raw || !raw.trim()) {
        return undefined;
    }
    const token = raw.match(MESSAGE_ID_TOKEN_RE)?.[0];
    if (token) {
        return token;
    }
    const trimmed = raw.trim();
    return trimmed.includes('@') ? ensureAngleBracketMessageId(trimmed) : trimmed;
}

function ensureAngleBracketMessageId(value: string): string {
    if (value.startsWith('<') && value.endsWith('>')) {
        return value;
    }
    return `<${value.replace(/^<+|>+$/g, '')}>`;
}

function extractBareLowerEmail(raw: string | undefined): string {
    if (!raw || !raw.trim()) {
        return '';
    }
    const parsed = ParseEmailAddressList(raw);
    if (parsed.length > 0) {
        return parsed[0].trim().toLowerCase();
    }
    return raw.trim().toLowerCase();
}
