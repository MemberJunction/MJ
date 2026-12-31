import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import { NormalizeUUID } from '@memberjunction/global';

export interface MessageSendRequest {
    readonly User: UserInfo;
    readonly Provider: IMetadataProvider;
    readonly Recipients: readonly string[];
    readonly MessageType: string;
}

export interface MessageSendReservation {
    Complete(): Promise<void>;
    Release(): Promise<void>;
}

export interface MessageSendPolicy {
    /** Atomically reserve one daily unit per recipient for the authenticated user. */
    Reserve(request: MessageSendRequest): Promise<MessageSendReservation>;
}

// Default daily recipient ceiling for standalone/CLI hosts that do not install a Redis-backed host policy.
const DEFAULT_STANDALONE_DAILY_RECIPIENTS = 100;
const DAY_MS = 24 * 60 * 60 * 1000;
// Upper bound for channel-specific recipient identifiers (WhatsApp JIDs, Messenger PSIDs, push device tokens).
const MAX_CHANNEL_RECIPIENT_LENGTH = 512;

class DefaultStandaloneMessageSendPolicy implements MessageSendPolicy {
    private readonly counts = new Map<string, { Count: number; ResetAt: number }>();

    public async Reserve(request: MessageSendRequest): Promise<MessageSendReservation> {
        const userId = NormalizeUUID(request.User?.ID);
        if (!userId || !request.Recipients.length) {
            throw new Error('Message could not be authorized.');
        }
        const now = Date.now();
        const dayKey = `${userId}:${new Date(now).toISOString().slice(0, 10)}`;
        const current = this.counts.get(dayKey);
        const existing = current && current.ResetAt > now ? current.Count : 0;
        const delta = request.Recipients.length;
        if (existing + delta > DEFAULT_STANDALONE_DAILY_RECIPIENTS) {
            throw new Error('Daily message recipient limit exceeded.');
        }
        const resetAt = current && current.ResetAt > now ? current.ResetAt : now + DAY_MS;
        this.counts.set(dayKey, { Count: existing + delta, ResetAt: resetAt });
        let settled = false;
        return {
            Complete: async () => { settled = true; },
            Release: async () => {
                if (settled) return;
                settled = true;
                const entry = this.counts.get(dayKey);
                if (entry) {
                    entry.Count = Math.max(0, entry.Count - delta);
                }
            },
        };
    }
}

const defaultStandalonePolicy = new DefaultStandaloneMessageSendPolicy();
let customPolicy: MessageSendPolicy | null | undefined = undefined;

/**
 * Installs a host-level message send policy (e.g. Redis-backed `UsageReservations` in MJAPI).
 * Pass `null` to explicitly disable outbound sends, or omit to use the default standalone policy.
 */
export function SetMessageSendPolicy(value: MessageSendPolicy | null | undefined): void {
    customPolicy = value;
}

export function GetMessageSendPolicy(): MessageSendPolicy | null {
    return customPolicy === undefined ? defaultStandalonePolicy : customPolicy;
}

export interface RecipientPolicy {
    readonly AllowedDomains?: readonly string[];
    readonly AllowedRecipients?: readonly string[];
}

function permitted(values: readonly string[] | undefined, value: string): boolean {
    return !values?.length || values.some(entry => entry.trim().toLowerCase() === value.toLowerCase());
}

/** Keep every token, including empty ones. A forgiving inbound parser could silently drop a recipient. */
function splitRecipients(value: string): string[] | null {
    const addresses: string[] = [];
    let quoted = false;
    let start = 0;
    for (let i = 0; i <= value.length; i++) {
        if (value[i] === '"') quoted = !quoted;
        if (quoted || (i !== value.length && value[i] !== ',' && value[i] !== ';')) continue;
        const token = value.slice(start, i).trim();
        const named = /^(?:"[^"<>@]*"\s*|[^"<>@,;]*)<([^<>"\s]+)>$/.exec(token);
        addresses.push((named?.[1] ?? token).toLowerCase());
        start = i + 1;
    }
    return quoted ? null : addresses;
}

function isEmailMessageType(messageType: string): boolean {
    return /^(?:e-?mail|mail)$/i.test(messageType.trim());
}

function isPhoneMessageType(messageType: string): boolean {
    return /^(?:sms|mms)$/i.test(messageType.trim());
}

/** Send only parsed addresses, never the original display names or header syntax. */
export function EvaluateRecipientPolicy(to: string, messageType: string, rules: RecipientPolicy = {}): string[] | null {
    if (typeof to !== 'string' || !messageType?.trim() || /[\x00-\x1f\x7f]/.test(to)) return null;
    const phone = isPhoneMessageType(messageType);
    const email = isEmailMessageType(messageType);
    const recipients = email ? splitRecipients(to) : to.split(/[,;]/).map(value => value.trim());
    if (!recipients || recipients.length === 0) return null;
    for (const address of recipients) {
        if (!address || !permitted(rules.AllowedRecipients, address)) return null;
        if (phone) {
            if (!/^\+[1-9]\d{1,14}$/.test(address) || rules.AllowedDomains?.length) return null;
            continue;
        }
        if (email) {
            const [local, domain, ...extra] = address.split('@');
            // Internet mail path and local-part limits, excluding angle brackets.
            if (extra.length || !domain || address.length > 254 || local.length > 64 ||
                !/^[a-z0-9_+%'=-]+(?:\.[a-z0-9_+%'=-]+)*$/.test(local)) return null;
            const labels = domain.split('.');
            if (labels.length < 2 || labels.some(label => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) return null;
            if (!permitted(rules.AllowedDomains, domain)) return null;
            continue;
        }
        // Non-email, non-SMS messaging channels (WhatsApp, Messenger, Push, Slack, Teams, etc.):
        // require a bounded non-whitespace recipient token and refuse domain-only allowlists.
        if (address.length > MAX_CHANNEL_RECIPIENT_LENGTH || /\s/.test(address) || rules.AllowedDomains?.length) return null;
    }
    return recipients;
}
