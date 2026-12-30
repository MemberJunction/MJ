import type { IMetadataProvider, UserInfo } from '@memberjunction/core';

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

let policy: MessageSendPolicy | null = null;

export function SetMessageSendPolicy(value: MessageSendPolicy | null): void {
    policy = value;
}

export function GetMessageSendPolicy(): MessageSendPolicy | null {
    return policy;
}

export interface RecipientPolicy {
    readonly AllowedDomains?: readonly string[];
    readonly AllowedRecipients?: readonly string[];
}

function permitted(values: readonly string[] | undefined, value: string): boolean {
    return !values?.length || values.some(entry => entry.trim().toLowerCase() === value);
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

/** Send only parsed addresses, never the original display names or header syntax. */
export function EvaluateRecipientPolicy(to: string, messageType: string, rules: RecipientPolicy = {}): string[] | null {
    if (typeof to !== 'string' || /[\x00-\x1f\x7f]/.test(to)) return null;
    const phone = /^(sms|mms)$/i.test(messageType.trim());
    const recipients = phone ? to.split(/[,;]/).map(value => value.trim()) : splitRecipients(to);
    if (!recipients) return null;
    for (const address of recipients) {
        if (!permitted(rules.AllowedRecipients, address)) return null;
        if (phone) {
            if (!/^\+[1-9]\d{1,14}$/.test(address) || rules.AllowedDomains?.length) return null;
            continue;
        }
        const [local, domain, ...extra] = address.split('@');
        // Internet mail path and local-part limits, excluding angle brackets.
        if (extra.length || !domain || address.length > 254 || local.length > 64 ||
            !/^[a-z0-9_+%'=-]+(?:\.[a-z0-9_+%'=-]+)*$/.test(local)) return null;
        const labels = domain.split('.');
        if (labels.length < 2 || labels.some(label => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) return null;
        if (!permitted(rules.AllowedDomains, domain)) return null;
    }
    return recipients;
}
