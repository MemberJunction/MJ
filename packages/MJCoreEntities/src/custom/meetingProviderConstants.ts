import type {
    MJMeetingProviderEntity,
    MJUserConnectedAccountTypeEntity,
} from '../generated/entity_subclasses';

/**
 * Entity names for the unified meeting-provider registry, metadata-driven connected account
 * types, per-user connected accounts, encrypted token vault, and polymorphic account bindings.
 */
export const MEETING_PROVIDER_ENTITY_NAME = 'MJ: Meeting Providers' as const;
export const USER_CONNECTED_ACCOUNT_TYPE_ENTITY_NAME = 'MJ: User Connected Account Types' as const;
export const USER_CONNECTED_ACCOUNT_ENTITY_NAME = 'MJ: User Connected Accounts' as const;
export const USER_CONNECTED_ACCOUNT_TOKEN_ENTITY_NAME = 'MJ: User Connected Account Tokens' as const;
export const USER_CONNECTED_ACCOUNT_BINDING_ENTITY_NAME = 'MJ: User Connected Account Bindings' as const;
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
    MJ_MEET: '712FBDAC-8F21-4AE8-98D8-4A5510418037',
} as const);

export type MeetingProviderID = (typeof MEETING_PROVIDER_IDS)[keyof typeof MEETING_PROVIDER_IDS];

/**
 * Stable provider codes corresponding to `MJ: Meeting Providers.Code`.
 */
export const MEETING_PROVIDER_CODES = Object.freeze({
    ZOOM: 'Zoom',
    TEAMS: 'Teams',
    GOOGLE_MEET: 'GoogleMeet',
    MJ_MEET: 'MJMeet',
} as const);

export type MeetingProviderCode = (typeof MEETING_PROVIDER_CODES)[keyof typeof MEETING_PROVIDER_CODES];

/**
 * Deterministic UUIDs for the seeded `MJ: User Connected Account Types` rows in
 * `metadata/user-connected-account-types/.user-connected-account-types.json`.
 */
export const USER_CONNECTED_ACCOUNT_TYPE_IDS = Object.freeze({
    MICROSOFT_365: '48AB30EF-A276-4296-A6CB-2FDE7DADFA85',
    GOOGLE: '152F51CD-B915-4F9A-8294-38B677A2BCBD',
    SLACK: '5BD74A9F-AE6B-4B41-91C6-CEB34763F983',
    ZOOM: '9AEDAB74-7EAD-4151-9057-54B126A7CE7D',
    GITHUB: '41431084-3060-4A8A-92C7-C3641FB2EA60',
    HUBSPOT: '27348321-FC2C-4AFF-8FF1-D9C90F7F4CD4',
    LINEAR: 'BFAB1956-CC15-4BBE-BBB6-B512B998050E',
} as const);

export type UserConnectedAccountTypeID =
    (typeof USER_CONNECTED_ACCOUNT_TYPE_IDS)[keyof typeof USER_CONNECTED_ACCOUNT_TYPE_IDS];

/** Built-in provider names matching `MJ: Meeting Providers.ConnectedAccountProvider`. */
export type ConnectedAccountProvider = NonNullable<MJMeetingProviderEntity['ConnectedAccountProvider']>;

export const CONNECTED_ACCOUNT_PROVIDERS: Readonly<
    Record<'MICROSOFT_365' | 'GOOGLE' | 'SLACK' | 'ZOOM', ConnectedAccountProvider>
> = Object.freeze({
    MICROSOFT_365: 'Microsoft 365',
    GOOGLE: 'Google',
    SLACK: 'Slack',
    ZOOM: 'Zoom',
});

/** Value-list types derived directly from `MJUserConnectedAccountTypeEntity`. */
export type ConnectedAccountAuthFlow = MJUserConnectedAccountTypeEntity['AuthFlow'];
export type ConnectedAccountTypeCategory = MJUserConnectedAccountTypeEntity['Category'];
export type ConnectedAccountTypeStatus = MJUserConnectedAccountTypeEntity['Status'];

/** Scope option surfaced in binding scope pickers (from `OAuthConfigJSON` or `FieldSchemaJSON`). */
export interface ConnectedAccountScopeOption {
    // case-violation-ok-legacy-back-compat: matches JSON metadata schema property casing
    scope: string;
    // case-violation-ok-legacy-back-compat: matches JSON metadata schema property casing
    label: string;
    // case-violation-ok-legacy-back-compat: matches JSON metadata schema property casing
    description?: string;
}

/** Profile field mapping rules inside `UserConnectedAccountType.OAuthConfigJSON`. */
export interface ConnectedAccountProfileMapping {
    // case-violation-ok-legacy-back-compat: matches JSON metadata schema property casing
    externalAccountId?: string[];
    // case-violation-ok-legacy-back-compat: matches JSON metadata schema property casing
    externalEmail?: string[];
    // case-violation-ok-legacy-back-compat: matches JSON metadata schema property casing
    displayName?: string[];
    // case-violation-ok-legacy-back-compat: matches JSON metadata schema property casing
    tenantId?: string[];
}

/** Strongly-typed JSON schema for `UserConnectedAccountType.OAuthConfigJSON`. */
export interface ConnectedAccountOAuthConfig {
    // case-violation-ok-legacy-back-compat: matches JSON metadata schema property casing
    authorizeUrl: string;
    // case-violation-ok-legacy-back-compat: matches JSON metadata schema property casing
    tokenUrl: string;
    // case-violation-ok-legacy-back-compat: matches JSON metadata schema property casing
    userInfoUrl?: string;
    // case-violation-ok-legacy-back-compat: matches JSON metadata schema property casing
    revokeUrl?: string;
    // case-violation-ok-legacy-back-compat: matches JSON metadata schema property casing
    defaultScopes?: string;
    // case-violation-ok-legacy-back-compat: matches JSON metadata schema property casing
    scopeParam?: string;
    // case-violation-ok-legacy-back-compat: matches JSON metadata schema property casing
    extraAuthorizeParams?: Record<string, string>;
    // case-violation-ok-legacy-back-compat: matches JSON metadata schema property casing
    tokenAuthMethod?: 'body' | 'basic';
    // case-violation-ok-legacy-back-compat: matches JSON metadata schema property casing
    tokenResponseRoot?: string;
    // case-violation-ok-legacy-back-compat: matches JSON metadata schema property casing
    defaultTenantId?: string;
    // case-violation-ok-legacy-back-compat: matches JSON metadata schema property casing
    envPrefix?: string;
    // case-violation-ok-legacy-back-compat: matches JSON metadata schema property casing
    credentialNames?: string[];
    // case-violation-ok-legacy-back-compat: matches JSON metadata schema property casing
    profileMapping?: ConnectedAccountProfileMapping;
    // case-violation-ok-legacy-back-compat: matches JSON metadata schema property casing
    availableScopes?: ConnectedAccountScopeOption[];
}

/** Single input field inside `UserConnectedAccountType.FieldSchemaJSON`. */
export interface ConnectedAccountFieldDefinition {
    // case-violation-ok-legacy-back-compat: matches JSON metadata schema property casing
    name: string;
    // case-violation-ok-legacy-back-compat: matches JSON metadata schema property casing
    label: string;
    // case-violation-ok-legacy-back-compat: matches JSON metadata schema property casing
    type?: 'text' | 'password' | 'email' | 'url';
    // case-violation-ok-legacy-back-compat: matches JSON metadata schema property casing
    required?: boolean;
    // case-violation-ok-legacy-back-compat: matches JSON metadata schema property casing
    placeholder?: string;
    // case-violation-ok-legacy-back-compat: matches JSON metadata schema property casing
    helpText?: string;
    // case-violation-ok-legacy-back-compat: matches JSON metadata schema property casing
    isExternalAccountId?: boolean;
    // case-violation-ok-legacy-back-compat: matches JSON metadata schema property casing
    isExternalEmail?: boolean;
    // case-violation-ok-legacy-back-compat: matches JSON metadata schema property casing
    isDisplayName?: boolean;
    // case-violation-ok-legacy-back-compat: matches JSON metadata schema property casing
    isTenantId?: boolean;
}

/** Strongly-typed JSON schema for `UserConnectedAccountType.FieldSchemaJSON`. */
export interface ConnectedAccountFieldSchema {
    // case-violation-ok-legacy-back-compat: matches JSON metadata schema property casing
    tokenType?: string;
    // case-violation-ok-legacy-back-compat: matches JSON metadata schema property casing
    secretFields?: string[];
    // case-violation-ok-legacy-back-compat: matches JSON metadata schema property casing
    fields: ConnectedAccountFieldDefinition[];
    // case-violation-ok-legacy-back-compat: matches JSON metadata schema property casing
    availableScopes?: ConnectedAccountScopeOption[];
}
