import {
    type ConnectedAccountAuthFlow,
    type ConnectedAccountFieldSchema,
    type ConnectedAccountOAuthConfig,
    type ConnectedAccountScopeOption,
    type ConnectedAccountTypeCategory,
    type ConnectedAccountTypeStatus,
    MJUserConnectedAccountTypeEntity,
} from '@memberjunction/core-entities';
import { type IMetadataProvider } from '@memberjunction/core';
import { GetGlobalObjectStore, SafeJSONParse } from '@memberjunction/global';
import type { IUserConnectedAccountOAuthStore } from './UserConnectedAccountOAuthStore.js';

/** Built-in canonical OAuth provider display names preserved for backward-compatible callers/tests. */
export type ConnectedAccountProviderName = 'Microsoft 365' | 'Google' | 'Slack' | 'Zoom';
/** Built-in lowercase URL slugs preserved for backward-compatible callers/tests. */
export type ConnectedAccountProviderSlug = 'microsoft365' | 'google' | 'slack' | 'zoom';

/** Descriptor shape for built-in provider defaults (`CONNECTED_ACCOUNT_PROVIDER_CATALOG`). */
export interface ConnectedAccountProviderDescriptor {
    readonly Provider: ConnectedAccountProviderName;
    readonly Slug: ConnectedAccountProviderSlug;
    readonly DefaultScopes: string;
    readonly AvailableScopes?: readonly string[];
    readonly CredentialNames: readonly string[];
    readonly EnvPrefix: string;
}

/** Metadata-driven connected account type record loaded from `MJ: User Connected Account Types`. */
export interface ConnectedAccountTypeDescriptor {
    readonly ID: string;
    readonly Name: string;
    readonly Code: string;
    readonly Category: ConnectedAccountTypeCategory;
    readonly Description: string | null;
    readonly IconClass: string | null;
    readonly LogoURL: string | null;
    readonly AuthFlow: ConnectedAccountAuthFlow;
    readonly OAuthConfig: ConnectedAccountOAuthConfig | null;
    readonly FieldSchema: ConnectedAccountFieldSchema | null;
    readonly OrgAppCredentialID: string | null;
    readonly DriverClass: string | null;
    readonly IsEnabledForOrg: boolean;
    readonly AllowMultiplePerUser: boolean;
    readonly Status: ConnectedAccountTypeStatus;
}

/** Resolved org-level OAuth client application configuration for one metadata-driven account type. */
export interface ResolvedOAuthTypeAppConfig {
    readonly AccountType: ConnectedAccountTypeDescriptor;
    readonly OAuthConfig: ConnectedAccountOAuthConfig;
    readonly ClientId: string;
    readonly ClientSecret: string;
    readonly TenantId: string;
    readonly RedirectUri: string;
    readonly Scopes: string;
}

/** Public availability summary returned to Explorer UI so Connect actions render dynamically. */
export interface ConnectedAccountTypeAvailability {
    readonly TypeId: string;
    readonly Name: string;
    readonly Code: string;
    readonly Category: ConnectedAccountTypeCategory;
    readonly Description: string | null;
    readonly IconClass: string | null;
    readonly LogoURL: string | null;
    readonly AuthFlow: ConnectedAccountAuthFlow;
    readonly AllowMultiplePerUser: boolean;
    readonly EnabledForOrg: boolean;
    readonly PolicyAllowed: boolean;
    readonly PolicyBlockedReason: string | null;
    readonly Configured: boolean;
    readonly Available: boolean;
    readonly FieldSchema: ConnectedAccountFieldSchema | null;
    readonly DefaultScopes?: string | null;
    readonly AvailableScopes: readonly ConnectedAccountScopeOption[];
}

/** Result returned by `UserConnectedAccountOAuthService.StartConnectFlow`. */
export interface StartConnectFlowResult {
    readonly AuthorizeUrl: string;
    readonly LaunchUrl: string;
    readonly TypeId: string;
    readonly TypeName: string;
    readonly Provider: string;
    readonly TypeCode: string;
    readonly Slug: string;
    readonly State: string;
    readonly BrowserBindingNonce: string;
    readonly ExpiresAt: Date;
}

/** Result returned by `UserConnectedAccountOAuthService.RedeemLaunchTicket` (`M-1`). */
export interface RedeemLaunchTicketResult {
    readonly Ok: boolean;
    readonly TypeId?: string;
    readonly Provider: string;
    readonly Slug: string;
    readonly AuthorizeUrl?: string;
    readonly ExpectedAuthorizeTemplate?: string | null;
    readonly BrowserBindingNonce?: string;
    readonly CallbackPath?: string;
    readonly ErrorCode?: string;
    readonly ErrorMessage?: string;
}

/** Result returned by `UserConnectedAccountOAuthService.VerifyCallbackState`. */
export interface VerifyCallbackStateResult {
    readonly Ok: boolean;
    readonly TypeId?: string;
    readonly TypeName: string;
    readonly Provider: string;
    readonly TypeCode: string;
    readonly Slug: string;
    readonly Origin: string | null;
    readonly ErrorCode?: string;
    readonly ErrorMessage?: string;
}

/** Result returned by `UserConnectedAccountOAuthService.CompleteConnectFlow`. */
export interface CompleteConnectFlowResult {
    readonly Success: boolean;
    readonly TypeId?: string;
    readonly TypeName: string;
    readonly Provider: string;
    readonly TypeCode: string;
    readonly Slug: string;
    readonly ConnectedAccountId?: string;
    readonly ExternalEmail?: string | null;
    readonly GrantedScopes?: string | null;
    readonly TargetOrigin?: string | null;
    readonly ErrorCode?: string;
    readonly ErrorMessage?: string;
    readonly StatusCode?: number;
}

/** Result returned by `UserConnectedAccountOAuthService.ConnectSecretAccount` (never includes secret values). */
export interface ConnectSecretAccountResult {
    readonly Success: boolean;
    readonly TypeId: string;
    readonly TypeName: string;
    readonly TypeCode: string;
    readonly ConnectedAccountId: string;
    readonly ExternalAccountId: string;
    readonly ExternalEmail: string | null;
    readonly DisplayName: string | null;
    readonly Label: string | null;
}

/** Result returned by `UserConnectedAccountOAuthService.DisconnectAccount`. */
export interface DisconnectAccountResult {
    readonly Success: boolean;
    readonly TypeId: string;
    readonly TypeName: string;
    readonly Provider: string;
    readonly TypeCode: string;
    readonly DisconnectedCount: number;
    readonly PurgedTokenCount: number;
}

/** Injectable options for `UserConnectedAccountOAuthService`. */
export interface UserConnectedAccountOAuthServiceOptions {
    Store?: IUserConnectedAccountOAuthStore;
    FetchFn?: typeof fetch;
    HmacSecret?: string;
    ResolveRedirectUri?: (typeCode: string) => string;
    NowFn?: () => number;
    MetadataProvider?: IMetadataProvider;
}

/** Per-flow local PKCE & metadata context stored temporarily between `/start` and `/complete`. */
export interface PendingPkceEntry {
    CodeVerifier: string | null;
    CodeChallenge: string | null;
    UserId: string;
    TypeId: string;
    TypeName: string;
    TypeCode: string;
    Origin: string | null;
    Label: string | null;
    AccountId: string | null;
    RequestedScopes: string;
    ExplicitScopeReplace?: boolean;
    ExpiresAtMs: number;
}

/** Optional cluster-wide atomic single-use nonce/ticket store (e.g. Redis `SET NX PX`) preventing cross-replica replay. */
export interface ConnectedAccountOAuthReplayStore {
    TryConsumeNonce(nonce: string, ttlMs: number): Promise<boolean>;
}

export const OAUTH_REPLAY_STORE_KEY = '__MJ_CONNECTED_ACCOUNT_OAUTH_REPLAY_STORE__';

/** Registers or clears the cluster-wide replay store backing OAuth single-use nonce/ticket checks. */
export function SetConnectedAccountOAuthReplayStore(store: ConnectedAccountOAuthReplayStore | null): void {
    const globalStore = GetGlobalObjectStore();
    if (store) {
        globalStore[OAUTH_REPLAY_STORE_KEY] = store;
    } else {
        delete globalStore[OAUTH_REPLAY_STORE_KEY];
    }
}

/**
 * Validates Redis/shared-store availability at startup (`SF-3`): fails closed if
 * `MJ_MULTI_INSTANCE=true` without a shared Redis store, otherwise emits a startup warning.
 */
export function ValidateConnectedAccountClusterConfiguration(hasSharedRedisStore: boolean): {
    SingleInstanceOnly: boolean;
} {
    if (hasSharedRedisStore) {
        return { SingleInstanceOnly: false };
    }
    if (process.env['MJ_MULTI_INSTANCE']?.trim().toLowerCase() === 'true') {
        throw new Error(
            'MJ_MULTI_INSTANCE=true requires REDIS_URL so connected-account OAuth replay protection and token refresh locks work across MJAPI instances.'
        );
    }
    console.warn(
        '[MJServer] REDIS_URL is not configured; connected-account OAuth replay protection and token refresh locks are single-instance only. Configure REDIS_URL for multi-instance deployments.'
    );
    return { SingleInstanceOnly: true };
}

/** Ordered catalog of built-in OAuth provider defaults (overridden dynamically by `MJ: User Connected Account Types`). */
export const CONNECTED_ACCOUNT_PROVIDER_CATALOG: readonly ConnectedAccountProviderDescriptor[] = Object.freeze([
    {
        Provider: 'Microsoft 365',
        Slug: 'microsoft365',
        DefaultScopes: 'openid profile email offline_access User.Read User.ReadBasic.All Mail.ReadWrite Calendars.ReadWrite Files.Read.All',
        AvailableScopes: [
            'User.Read',
            'User.ReadBasic.All',
            'Mail.Read',
            'Mail.ReadWrite',
            'Mail.Send',
            'Mail.ReadWrite.Shared',
            'Mail.Send.Shared',
            'Calendars.Read',
            'Calendars.ReadWrite',
            'Files.Read.All',
            'OnlineMeetings.ReadWrite',
            'OnlineMeetingTranscript.Read.All',
            'Team.ReadBasic.All',
            'Channel.ReadBasic.All',
            'ChannelMessage.Read.All',
            'ChannelMessage.Send',
            'Chat.Read',
            'Chat.ReadWrite',
            'ChatMessage.Send',
        ],
        CredentialNames: ['OAuth - Microsoft 365', 'ConnectedAccount:Microsoft 365', 'OAuth:microsoft365'],
        EnvPrefix: 'OAUTH_MICROSOFT365',
    },
    {
        Provider: 'Google',
        Slug: 'google',
        DefaultScopes:
            'openid email profile https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/gmail.compose https://www.googleapis.com/auth/calendar',
        AvailableScopes: [
            'https://www.googleapis.com/auth/gmail.readonly',
            'https://www.googleapis.com/auth/gmail.modify',
            'https://mail.google.com/',
            'https://www.googleapis.com/auth/gmail.compose',
            'https://www.googleapis.com/auth/gmail.send',
            'https://www.googleapis.com/auth/calendar.readonly',
            'https://www.googleapis.com/auth/calendar.events',
            'https://www.googleapis.com/auth/calendar',
            'https://www.googleapis.com/auth/meetings.space.readonly',
            'https://www.googleapis.com/auth/chat.spaces.readonly',
            'https://www.googleapis.com/auth/chat.messages',
            'https://www.googleapis.com/auth/chat.messages.readonly',
            'https://www.googleapis.com/auth/chat.messages.create',
            'https://www.googleapis.com/auth/chat.messages.reactions',
            'https://www.googleapis.com/auth/chat.memberships.readonly',
            'https://www.googleapis.com/auth/chat.users.readstate.readonly',
            'https://www.googleapis.com/auth/chat.users.readstate',
        ],
        CredentialNames: ['OAuth - Google', 'ConnectedAccount:Google', 'OAuth:google'],
        EnvPrefix: 'OAUTH_GOOGLE',
    },
    {
        Provider: 'Slack',
        Slug: 'slack',
        DefaultScopes: 'channels:read,channels:history,users:read',
        AvailableScopes: [
            'channels:read',
            'channels:history',
            'groups:read',
            'groups:history',
            'im:read',
            'im:history',
            'mpim:read',
            'mpim:history',
            'users:read',
            'users:read.email',
        ],
        CredentialNames: ['OAuth - Slack', 'ConnectedAccount:Slack', 'OAuth:slack'],
        EnvPrefix: 'OAUTH_SLACK',
    },
    {
        Provider: 'Zoom',
        Slug: 'zoom',
        DefaultScopes: 'meeting:read meeting:write cloud_recording:read user:read',
        AvailableScopes: [
            'user:read',
            'meeting:read',
            'meeting:write',
            'cloud_recording:read',
        ],
        CredentialNames: ['OAuth - Zoom', 'ConnectedAccount:Zoom', 'OAuth:zoom'],
        EnvPrefix: 'OAUTH_ZOOM',
    },
]);

/** Common human aliases mapped to canonical `UserConnectedAccountType.Code` values. */
const LEGACY_CODE_ALIASES: Readonly<Record<string, string>> = Object.freeze({
    m365: 'microsoft365',
    microsoft: 'microsoft365',
    microsoft365: 'microsoft365',
    microsoftgraph: 'microsoft365',
    msgraph: 'microsoft365',
    gmail: 'google',
    google: 'google',
    slack: 'slack',
    zoom: 'zoom',
});

/** Normalizes any user/route code or provider name into a lowercase compact token for matching. */
export function NormalizeTypeLookupKey(raw: string | null | undefined): string {
    const compact = (raw ?? '').trim().toLowerCase().replace(/[\s_-]+/g, '');
    return LEGACY_CODE_ALIASES[compact] ?? compact;
}

/** Normalizes any built-in provider name or alias into its canonical built-in descriptor (`null` for custom types). */
export function NormalizeConnectedAccountProvider(
    raw: string | null | undefined
): ConnectedAccountProviderDescriptor | null {
    const key = NormalizeTypeLookupKey(raw);
    return CONNECTED_ACCOUNT_PROVIDER_CATALOG.find((item) => item.Slug === key) ?? null;
}

/** Maps a generated `MJUserConnectedAccountTypeEntity` row to a typed descriptor. */
export function MapAccountTypeEntityToDescriptor(
    entity: MJUserConnectedAccountTypeEntity
): ConnectedAccountTypeDescriptor {
    return {
        ID: entity.ID,
        Name: entity.Name,
        Code: entity.Code,
        Category: entity.Category,
        Description: entity.Description ?? null,
        IconClass: entity.IconClass ?? null,
        LogoURL: entity.LogoURL ?? null,
        AuthFlow: entity.AuthFlow,
        OAuthConfig: entity.OAuthConfigJSON
            ? SafeJSONParse<ConnectedAccountOAuthConfig>(entity.OAuthConfigJSON) ?? null
            : null,
        FieldSchema: entity.FieldSchemaJSON
            ? SafeJSONParse<ConnectedAccountFieldSchema>(entity.FieldSchemaJSON) ?? null
            : null,
        OrgAppCredentialID: entity.OrgAppCredentialID ?? null,
        DriverClass: entity.DriverClass ?? null,
        IsEnabledForOrg: Boolean(entity.IsEnabledForOrg),
        AllowMultiplePerUser: Boolean(entity.AllowMultiplePerUser),
        Status: entity.Status,
    };
}
