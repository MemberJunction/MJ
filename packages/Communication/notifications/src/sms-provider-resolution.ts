/**
 * @fileoverview Which Communication Providers send notification SMS, and in what order.
 *
 * SMS is bring-your-own-carrier: a deployment may run Twilio, Telnyx, SignalWire, or several of them. The notification
 * engine therefore resolves an ordered **chain** of providers and falls back down it when one fails, instead of
 * hard-coding a single carrier.
 *
 * Resolution order for the provider list (the first that is set wins):
 * 1. `mj.config.cjs` `notifications.smsProviders` (an ordered list);
 * 2. `mj.config.cjs` `notifications.smsProvider` (one name — the original setting);
 * 3. `NOTIFICATION_SMS_PROVIDERS` (comma-separated, ordered);
 * 4. `NOTIFICATION_SMS_PROVIDER` (one name);
 * 5. nothing set: **Twilio only** (the historical default), and only while it is active and can send. Other carriers
 *    are never auto-discovered as fallbacks: a seeded-but-unconfigured carrier would just add failed sends, and failing
 *    over after an ambiguous Twilio error (a timeout Twilio may already have accepted) risks a duplicate SMS. Multi-carrier
 *    failover is opt-in through an explicit list.
 *
 * Pure: no engine access, so it is unit-tested directly.
 *
 * @module @memberjunction/notifications
 */

import { UUIDSet } from '@memberjunction/global';

/** The historical default SMS provider, kept first when nothing is configured. */
export const LEGACY_DEFAULT_SMS_PROVIDER = 'Twilio';

/** The provider message type notification SMS are sent as, unless configured otherwise. */
export const DEFAULT_SMS_MESSAGE_TYPE = 'Standard SMS';

/** The `MJ: Communication Base Message Types`.`Type` for SMS. */
export const SMS_BASE_MESSAGE_TYPE = 'SMS';

/** Where the SMS provider settings come from (host config and environment). */
export interface SMSProviderSettingSources {
    HostList?: readonly string[] | null;
    HostSingle?: string | null;
    EnvList?: string | null;
    EnvSingle?: string | null;
}

/** The provider names the settings ask for, and which setting asked. */
export interface SMSProviderChoice {
    /** Ordered, de-duplicated provider names. */
    Names: string[];
    /** Human-readable source, for error messages. */
    Setting: string;
    /** False when nothing was configured and the legacy default (Twilio alone) applies. */
    Explicit: boolean;
}

/** The slice of a Communication Provider row the chain builder reads. */
export interface SMSProviderInfo {
    Name: string;
    Status?: string | null;
    /** `false` for receive-only providers, which never belong in an outbound chain. */
    SupportsSending?: boolean | null;
    MessageTypes?: ReadonlyArray<{ Name: string; CommunicationBaseMessageTypeID: string }> | null;
}

/** One provider to try, with the provider message type name to send as. */
export interface SMSProviderCandidate {
    ProviderName: string;
    MessageTypeName: string;
}

/** The chain to try, plus configured names that matched no provider (for a warning). */
export interface SMSProviderChain {
    Chain: SMSProviderCandidate[];
    Unknown: string[];
    /** Providers that exist but were left out because they cannot send (inactive default, or `SupportsSending=false`). */
    Unusable: string[];
}

/** Picks the SMS provider list from the settings (see the module comment for the order). */
export function ResolveSMSProviderChoice(sources: SMSProviderSettingSources): SMSProviderChoice {
    const hostList = dedupeNames(sources.HostList ?? []);
    if (hostList.length > 0) {
        return { Names: hostList, Setting: 'mj.config.cjs notifications.smsProviders', Explicit: true };
    }
    const hostSingle = (sources.HostSingle ?? '').trim();
    if (hostSingle) {
        return { Names: [hostSingle], Setting: 'mj.config.cjs notifications.smsProvider', Explicit: true };
    }
    const envList = dedupeNames((sources.EnvList ?? '').split(','));
    if (envList.length > 0) {
        return { Names: envList, Setting: 'NOTIFICATION_SMS_PROVIDERS', Explicit: true };
    }
    const envSingle = (sources.EnvSingle ?? '').trim();
    if (envSingle) {
        return { Names: [envSingle], Setting: 'NOTIFICATION_SMS_PROVIDER', Explicit: true };
    }
    return {
        Names: [LEGACY_DEFAULT_SMS_PROVIDER],
        Setting: 'the default (set NOTIFICATION_SMS_PROVIDERS or notifications.smsProviders to change it)',
        Explicit: false,
    };
}

/**
 * Builds the ordered chain of providers to try.
 *
 * - Explicit choice: exactly the named providers that exist (matched case-insensitively), in the configured order,
 *   minus any that cannot send (`SupportsSending=false`). An inactive provider is kept — the operator named it.
 * - Default choice: Twilio alone, when it exists, is active and can send. Nothing else is auto-discovered.
 *
 * Each candidate carries the message type to send as: the configured name when the provider has it, otherwise the
 * provider's own SMS-based message type, otherwise the configured name (the engine then reports the mismatch).
 */
export function BuildSMSProviderChain(
    choice: SMSProviderChoice,
    providers: readonly SMSProviderInfo[],
    messageTypeName: string,
    smsBaseMessageTypeID: string | null,
): SMSProviderChain {
    const byName = new Map(providers.map((p) => [p.Name.trim().toLowerCase(), p]));
    const smsBaseTypes = new UUIDSet(smsBaseMessageTypeID ? [smsBaseMessageTypeID] : []);
    const toCandidate = (p: SMSProviderInfo): SMSProviderCandidate => ({ ProviderName: p.Name, MessageTypeName: pickMessageType(p, messageTypeName, smsBaseTypes) });

    if (choice.Explicit) {
        const known = choice.Names.map((n) => byName.get(n.toLowerCase())).filter((p): p is SMSProviderInfo => p !== undefined);
        const unknown = choice.Names.filter((n) => !byName.has(n.toLowerCase()));
        return {
            Chain: known.filter(canSend).map(toCandidate),
            Unknown: unknown,
            Unusable: known.filter((p) => !canSend(p)).map((p) => p.Name),
        };
    }

    const legacy = byName.get(LEGACY_DEFAULT_SMS_PROVIDER.toLowerCase());
    if (!legacy) {
        return { Chain: [], Unknown: [LEGACY_DEFAULT_SMS_PROVIDER], Unusable: [] };
    }
    if (!isActive(legacy) || !canSend(legacy)) {
        return { Chain: [], Unknown: [], Unusable: [legacy.Name] };
    }
    return { Chain: [toCandidate(legacy)], Unknown: [], Unusable: [] };
}

function dedupeNames(names: readonly string[]): string[] {
    const seen = new Set<string>();
    const result: string[] = [];
    for (const raw of names) {
        const name = raw.trim();
        if (name && !seen.has(name.toLowerCase())) {
            seen.add(name.toLowerCase());
            result.push(name);
        }
    }
    return result;
}

function isActive(p: SMSProviderInfo): boolean {
    return !p.Status || p.Status.trim().toLowerCase() === 'active';
}

function canSend(p: SMSProviderInfo): boolean {
    return p.SupportsSending !== false;
}

function pickMessageType(p: SMSProviderInfo, messageTypeName: string, smsBaseTypes: UUIDSet): string {
    const types = p.MessageTypes ?? [];
    const wanted = messageTypeName.trim().toLowerCase();
    const exact = types.find((mt) => mt.Name.trim().toLowerCase() === wanted);
    if (exact) {
        return exact.Name;
    }
    const smsBased = types.find((mt) => smsBaseTypes.Has(mt.CommunicationBaseMessageTypeID));
    return smsBased ? smsBased.Name : messageTypeName;
}
