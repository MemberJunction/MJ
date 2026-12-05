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
    const cleaned = body.trim().replace(/[.!?]+$/, '').trim().toLowerCase();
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
