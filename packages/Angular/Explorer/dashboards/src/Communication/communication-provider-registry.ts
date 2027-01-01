/**
 * One registry for how the Communication dashboard surfaces (Monitor, Logs & Threads, Providers & Ingress) present a
 * Communication Provider: its channel, icon, and logo/colour class.
 *
 * Bring-your-own-carrier means the provider list is open-ended (Twilio, Telnyx, SignalWire, Vonage, …), so nothing here
 * special-cases a single vendor. Known providers get their entry; anything else is classified from its metadata (the
 * base message types its `MJ: Communication Provider Message Types` rows point at) and, failing that, from keywords in
 * its name, and gets a clean generic icon for its channel.
 */

/** The channel a provider delivers on. */
export type CommunicationProviderChannel = 'Email' | 'SMS' | 'Voice' | 'Push' | 'Messaging' | 'Other';

/** How a provider is presented. */
export interface CommunicationProviderVisual {
    /** Stable slug (`twilio`, `telnyx`, `sendgrid`, …); a slug of the name for unknown providers. */
    Key: string;
    Channel: CommunicationProviderChannel;
    /** Font Awesome classes. */
    IconClass: string;
    /** CSS modifier for logo tiles / colour accents (`''` = the neutral default style). */
    LogoClass: string;
}

interface ProviderRegistryEntry {
    Key: string;
    /** Lower-case substrings (or patterns) of the provider name that identify it. The first matching entry wins. */
    Match: ReadonlyArray<string | RegExp>;
    Channel: CommunicationProviderChannel;
    IconClass: string;
    LogoClass: string;
}

/** Generic icon per channel, used for providers the registry does not know. */
export const CHANNEL_ICON_CLASSES: Readonly<Record<CommunicationProviderChannel, string>> = {
    Email: 'fa-solid fa-envelope',
    SMS: 'fa-solid fa-comment-sms',
    Voice: 'fa-solid fa-phone',
    Push: 'fa-solid fa-mobile-screen-button',
    Messaging: 'fa-solid fa-comments',
    Other: 'fa-solid fa-server',
};

/** Generic logo class per channel (styled once in each surface's CSS); `''` keeps the neutral tile. */
export const CHANNEL_LOGO_CLASSES: Readonly<Record<CommunicationProviderChannel, string>> = {
    Email: '',
    SMS: 'sms',
    Voice: 'sms',
    Push: 'expo-push',
    Messaging: '',
    Other: '',
};

const SMS_ICON = CHANNEL_ICON_CLASSES.SMS;

/**
 * Known providers, most specific first (`Microsoft Teams` must win over the generic `microsoft` → Graph entry).
 * Twilio keeps its historical `twilio` class; other SMS/voice carriers share the generic `sms` style.
 */
const PROVIDER_REGISTRY: readonly ProviderRegistryEntry[] = [
    { Key: 'sendgrid', Match: ['sendgrid'], Channel: 'Email', IconClass: 'fa-solid fa-envelope', LogoClass: 'sendgrid' },
    { Key: 'postmark', Match: ['postmark'], Channel: 'Email', IconClass: 'fa-solid fa-envelope', LogoClass: 'postmark' },
    { Key: 'twilio', Match: ['twilio'], Channel: 'SMS', IconClass: SMS_ICON, LogoClass: 'twilio' },
    { Key: 'telnyx', Match: ['telnyx'], Channel: 'SMS', IconClass: SMS_ICON, LogoClass: 'sms' },
    { Key: 'signalwire', Match: ['signalwire'], Channel: 'SMS', IconClass: SMS_ICON, LogoClass: 'sms' },
    { Key: 'vonage', Match: ['vonage', 'nexmo'], Channel: 'SMS', IconClass: SMS_ICON, LogoClass: 'sms' },
    { Key: 'plivo', Match: ['plivo'], Channel: 'SMS', IconClass: SMS_ICON, LogoClass: 'sms' },
    { Key: 'bandwidth', Match: ['bandwidth'], Channel: 'SMS', IconClass: SMS_ICON, LogoClass: 'sms' },
    { Key: 'sinch', Match: ['sinch'], Channel: 'SMS', IconClass: SMS_ICON, LogoClass: 'sms' },
    { Key: 'messagebird', Match: ['messagebird', 'bird.com'], Channel: 'SMS', IconClass: SMS_ICON, LogoClass: 'sms' },
    { Key: 'expo', Match: ['expo'], Channel: 'Push', IconClass: CHANNEL_ICON_CLASSES.Push, LogoClass: 'expo-push' },
    { Key: 'slack', Match: ['slack'], Channel: 'Messaging', IconClass: 'fa-brands fa-slack', LogoClass: '' },
    { Key: 'teams', Match: ['microsoft teams'], Channel: 'Messaging', IconClass: 'fa-brands fa-microsoft', LogoClass: 'msgraph' },
    { Key: 'gmail', Match: ['gmail', 'google'], Channel: 'Email', IconClass: 'fa-brands fa-google', LogoClass: 'gmail' },
    { Key: 'msgraph', Match: ['microsoft', 'graph', 'outlook'], Channel: 'Email', IconClass: 'fa-brands fa-microsoft', LogoClass: 'msgraph' },
    { Key: 'aws-ses', Match: ['aws', 'amazon', /\bses\b/], Channel: 'Email', IconClass: 'fa-brands fa-aws', LogoClass: '' },
];

/** Base message type names (`MJ: Communication Base Message Types`.`Type`) → channel. */
const BASE_TYPE_CHANNELS: Readonly<Record<string, CommunicationProviderChannel>> = {
    sms: 'SMS',
    mms: 'SMS',
    voice: 'Voice',
    email: 'Email',
    push: 'Push',
    messaging: 'Messaging',
};

/** When a provider has several base message types, the channel it is presented as (SMS carriers often list Email too). */
const CHANNEL_PRECEDENCE: readonly CommunicationProviderChannel[] = ['SMS', 'Voice', 'Push', 'Messaging', 'Email'];

/**
 * Resolves how to present a provider.
 *
 * @param providerName The provider's `Name`.
 * @param baseMessageTypes The `Type` of each base message type the provider supports, when the caller has them.
 */
export function ResolveCommunicationProviderVisual(
    providerName: string | null | undefined,
    baseMessageTypes?: ReadonlyArray<string | null | undefined> | null,
): CommunicationProviderVisual {
    const name = (providerName ?? '').trim().toLowerCase();
    const known = name ? PROVIDER_REGISTRY.find((entry) => entry.Match.some((m) => (typeof m === 'string' ? name.includes(m) : m.test(name)))) : undefined;
    if (known) {
        return { Key: known.Key, Channel: known.Channel, IconClass: known.IconClass, LogoClass: known.LogoClass };
    }
    const channel = channelFromMetadata(baseMessageTypes) ?? channelFromName(name);
    return {
        Key: name.replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'provider',
        Channel: channel,
        IconClass: CHANNEL_ICON_CLASSES[channel],
        LogoClass: CHANNEL_LOGO_CLASSES[channel],
    };
}

/** True for providers that send email or SMS (the surfaces that show inbound ingress settings for them). */
export function IsEmailOrSmsChannel(channel: CommunicationProviderChannel): boolean {
    return channel === 'Email' || channel === 'SMS';
}

function channelFromMetadata(types: ReadonlyArray<string | null | undefined> | null | undefined): CommunicationProviderChannel | null {
    const channels = new Set<CommunicationProviderChannel>();
    for (const t of types ?? []) {
        const channel = BASE_TYPE_CHANNELS[(t ?? '').trim().toLowerCase()];
        if (channel) channels.add(channel);
    }
    return CHANNEL_PRECEDENCE.find((c) => channels.has(c)) ?? null;
}

function channelFromName(name: string): CommunicationProviderChannel {
    if (/\b(sms|mms|text(ing)?)\b/.test(name)) return 'SMS';
    if (/\b(voice|sip|telephony|phone)\b/.test(name)) return 'Voice';
    if (name.includes('push')) return 'Push';
    if (name.includes('mail')) return 'Email';
    return 'Other';
}
