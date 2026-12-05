import type { MJUserConnectedAccountEntity } from '../generated/entity_subclasses';

/**
 * Entity names for the unified meeting-provider registry and per-user connected accounts
 * introduced in Chief of Staff Workstream D / E (`6-pre-sources`).
 */
export const MEETING_PROVIDER_ENTITY_NAME = 'MJ: Meeting Providers' as const;
export const USER_CONNECTED_ACCOUNT_ENTITY_NAME = 'MJ: User Connected Accounts' as const;
export const USER_CONNECTED_ACCOUNT_TOKEN_ENTITY_NAME = 'MJ: User Connected Account Tokens' as const;
export const TRANSCRIPT_ENTITY_NAME = 'MJ: Transcripts' as const;

/**
 * Fixed seeded UUIDs for the built-in `MJ: Meeting Providers` rows in
 * `metadata/meeting-providers/.meeting-providers.json`.
 *
 * Always compare meeting providers by these stable IDs rather than display names.
 */
export const MEETING_PROVIDER_IDS = Object.freeze({
    ZOOM: '4F9E3C12-7A4D-4B8E-91C5-2E8A6D104F01',
    MICROSOFT_TEAMS: '8B2C5E41-3D9A-4F62-A7E1-5C4B9E207A02',
    GOOGLE_MEET: 'D17A9B34-6E2F-4C18-8B53-9F1E4A308C03',
} as const);

export type MeetingProviderID = (typeof MEETING_PROVIDER_IDS)[keyof typeof MEETING_PROVIDER_IDS];

/**
 * Stable provider codes corresponding to `MJ: Meeting Providers.Code`.
 */
export const MEETING_PROVIDER_CODES = Object.freeze({
    ZOOM: 'Zoom',
    TEAMS: 'Teams',
    GOOGLE_MEET: 'GoogleMeet',
} as const);

export type MeetingProviderCode = (typeof MEETING_PROVIDER_CODES)[keyof typeof MEETING_PROVIDER_CODES];

/**
 * Provider values for `MJ: User Connected Accounts.Provider`, derived from the generated entity union.
 */
export type ConnectedAccountProvider = MJUserConnectedAccountEntity['Provider'];

export const CONNECTED_ACCOUNT_PROVIDERS: Readonly<Record<'MICROSOFT_365' | 'GOOGLE' | 'SLACK' | 'ZOOM', ConnectedAccountProvider>> =
    Object.freeze({
        MICROSOFT_365: 'Microsoft 365',
        GOOGLE: 'Google',
        SLACK: 'Slack',
        ZOOM: 'Zoom',
    });
