/**
 * @fileoverview Channel-neutral inbound communication message contracts, address normalization,
 * CTIA SMS compliance keyword classification (`STOP`/`HELP`/`START`), and Twilio MMS media
 * extraction shared across ingress, WorkQueue processing, routing, and governed reply actions.
 *
 * @module @memberjunction/communication-engine
 */

import crypto from 'node:crypto';
import type { NormalizedNotification } from '@memberjunction/communication-types';

/** Normalized channel family for an inbound communication message. */
export type InboundCommsChannel = 'Email' | 'SMS' | 'Messaging' | 'Phone' | 'Calendar';

/** Attachment or media link carried on an inbound communication message. */
export interface InboundCommsAttachment {
    readonly Url?: string;
    readonly FileName?: string;
    readonly ContentType: string;
    readonly SizeBytes?: number;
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

function extractClausePropertyValue(clause: string, propName: string): string | null {
    // Matches `propName=value` terminated by whitespace, ';', '(', ')', or end of clause.
    const escaped = propName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const regex = new RegExp(`(?:^|[\\s;])${escaped}=([a-z0-9@._-]+)(?=$|[\\s;()])`, 'i');
    const match = regex.exec(clause);
    if (!match) {
        return null;
    }
    const rawVal = match[1].toLowerCase();
    return rawVal.includes('@') ? rawVal.split('@')[1] : rawVal;
}

/**
 * Evaluates provider-supplied email sender authentication evidence (SendGrid Inbound Parse
 * `SPF` / `dkim` fields, or RFC 8601 `Authentication-Results` header from Microsoft Graph / Gmail)
 * strictly aligned with the exact normalized `From` domain.
 *
 * Security invariant: strictly tokenized per-entry / per-clause matching with exact domain equality;
 * NEVER uses unanchored substring checks so `{@evil.com : pass, @victim.com : fail}`,
 * `{@victim.com.evil.com : pass}`, and cross-clause `dmarc=fail` spoofs all return `Verified: false`.
 */
export function EvaluateInboundEmailSenderAuth(
    fromAddress: string,
    rawData?: Record<string, unknown>,
    headers?: Record<string, string>
): { Verified: boolean; Detail: string } {
    const normalizedFrom = NormalizeInboundAddress('Email', fromAddress);
    const fromDomain = normalizedFrom.includes('@') ? normalizedFrom.split('@')[1].toLowerCase() : '';
    if (!fromDomain || !/^[a-z0-9.-]+$/.test(fromDomain)) {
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

    // 2. Standard RFC 8601 Authentication-Results header (Microsoft Graph / Gmail / Postmark / SMTP).
    const authHeader =
        (headers &&
            Object.entries(headers).find(([k]) => k.toLowerCase() === 'authentication-results')?.[1]) ??
        (rawData && typeof rawData['authenticationResults'] === 'string'
            ? rawData['authenticationResults']
            : rawData && typeof rawData['Authentication-Results'] === 'string'
              ? rawData['Authentication-Results']
              : extractHeaderFromRawArray(rawData, 'authentication-results'));

    if (authHeader && authHeader.trim().length > 0) {
        // RFC 8601 format: authserv-id; resinfo1; resinfo2; ...
        const clauses = authHeader
            .split(';')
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

/**
 * Extracts a header value from provider payloads that deliver headers as an array of
 * `{ Name, Value }` objects (e.g., Postmark Inbound Webhook `Headers`).
 */
function extractHeaderFromRawArray(
    rawData: Record<string, unknown> | undefined,
    targetHeaderLower: string
): string {
    if (!rawData || typeof rawData !== 'object') {
        return '';
    }
    const headers = rawData['Headers'] ?? rawData['headers'];
    if (!Array.isArray(headers)) {
        return '';
    }
    for (const entry of headers) {
        if (!entry || typeof entry !== 'object') {
            continue;
        }
        const record = entry as { Name?: unknown; name?: unknown; Value?: unknown; value?: unknown };
        const name = typeof record.Name === 'string' ? record.Name : typeof record.name === 'string' ? record.name : '';
        const value = typeof record.Value === 'string' ? record.Value : typeof record.value === 'string' ? record.value : '';
        if (name.trim().toLowerCase() === targetHeaderLower && value.trim().length > 0) {
            return value.trim();
        }
    }
    return '';
}

/** Result returned by the pluggable inbound message router callback. */
export interface InboundCommsRouteResult {
    readonly Routed: boolean;
    readonly ReasonCode: string;
    readonly Message: string;
}

/** Callback registered by the host server to route normalized inbound messages into agent wakes. */
export type InboundCommsRouterCallback = (
    message: InboundCommsMessage
) => Promise<InboundCommsRouteResult>;
