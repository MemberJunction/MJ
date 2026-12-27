import { Platform } from 'react-native';

/**
 * Mobile app environment configuration.
 *
 * All endpoint and identity provider settings are read from Expo public
 * environment variables (`EXPO_PUBLIC_*`) so zero tenant IDs, client IDs,
 * or personal endpoints are hardcoded in committed source. Copy `.env.example`
 * to `.env` in `packages/MobileApp/` for local development.
 *
 * Auth0 native app setup (when using Auth0):
 *   - Application Type: Native
 *   - Allowed Callback URLs: `memberjunction://auth`
 *   - Allowed Logout URLs:   `memberjunction://auth`
 *   - Refresh Token Rotation: enabled
 *   - Token Settings -> Refresh Token Behavior: Rotating
 *
 * Microsoft Entra ID / MSAL setup (when using Microsoft):
 *   - Platform: Mobile and desktop applications
 *   - Redirect URI: `memberjunction://auth`
 *   - Advanced settings: enable "Allow public client flows"
 *
 * Catalog vs. env client ID precedence (`ResolveLoginAuthOptions`):
 *   - When `GET /auth/providers` returns an Auth0 or MSAL row targeting the same tenant
 *     as `EXPO_PUBLIC_AUTH0_DOMAIN` / `EXPO_PUBLIC_MSAL_TENANT_ID`, the build-time native
 *     `clientId` is preferred so mobile uses the Native app with `memberjunction://auth`
 *     registered instead of Explorer's web SPA client.
 *   - When a catalog row omits `domain`/`issuer` or `clientId` on the default workspace
 *     (with no conflicting tenant), it falls back to the build-time `EXPO_PUBLIC_*` config.
 *   - Build-time `EXPO_PUBLIC_*` client IDs are never applied to a different tenant.
 *   - Native mobile auth always unions requested scopes with `openid`, `profile`, and
 *     `offline_access` so both `idToken` and rotating refresh tokens are issued.
 */

/** Standard default MJAPI GraphQL port when no explicit endpoint is provided. */
export const DEFAULT_MJ_API_PORT = '4000';

/** Default OAuth scopes requested for Auth0 login. */
export const DEFAULT_AUTH0_SCOPES: readonly string[] = ['openid', 'profile', 'email', 'offline_access'];

/** Default OAuth scopes requested for Microsoft Entra ID (MSAL) login. */
export const DEFAULT_MSAL_SCOPES: readonly string[] = ['openid', 'profile', 'User.Read', 'offline_access'];

/** Environment variable bag shape accepted by {@link ResolveMobileEnv}. */
export type MobileEnvInput = Readonly<Record<string, string | undefined>>;

/** Resolved runtime configuration for the mobile app. */
export interface MobileEnvConfig {
    /** MJAPI GraphQL HTTP endpoint (e.g. `http://localhost:4000/graphql`). */
    readonly graphqlUrl: string; // case-violation-ok-legacy-back-compat: existing Env property contract across app & auth modules
    /** MJAPI GraphQL WebSocket endpoint (e.g. `ws://localhost:4000/graphql`). */
    readonly graphqlWsUrl: string; // case-violation-ok-legacy-back-compat: existing Env property contract across app & auth modules
    /** Explicit `EXPO_PUBLIC_MJ_GRAPHQL_URL` override when set (empty when falling back to local dev defaults). */
    readonly ExplicitGraphqlUrl: string;
    /** Explicit `EXPO_PUBLIC_MJ_GRAPHQL_WS_URL` override when set (empty when derived from HTTP URL). */
    readonly ExplicitGraphqlWsUrl: string;
    /** Auth0 tenant domain (empty when Auth0 is not configured). */
    readonly auth0Domain: string; // case-violation-ok-legacy-back-compat: existing Env property contract across app & auth modules
    /** Auth0 native application client ID (empty when Auth0 is not configured). */
    readonly auth0ClientId: string; // case-violation-ok-legacy-back-compat: existing Env property contract across app & auth modules
    /** Auth0 OAuth scopes. */
    readonly auth0Scopes: readonly string[]; // case-violation-ok-legacy-back-compat: existing Env property contract across app & auth modules
    /**
     * Opt-in flag (`EXPO_PUBLIC_AUTH0_END_SESSION_ON_SIGN_OUT=true`) to also open Auth0's
     * `/v2/logout` endpoint on sign-out. Requires `<scheme>://auth` under the Auth0 app's
     * Allowed Logout URLs; defaults to `false` (user switching still works via `prompt=login`).
     */
    readonly Auth0EndSessionOnSignOut: boolean;
    /** Microsoft Entra ID tenant ID (empty when MSAL is not configured). */
    readonly msalTenantId: string; // case-violation-ok-legacy-back-compat: existing Env property contract across app & auth modules
    /** Microsoft Entra ID application client ID (empty when MSAL is not configured). */
    readonly msalClientId: string; // case-violation-ok-legacy-back-compat: existing Env property contract across app & auth modules
    /** Derived Microsoft Entra ID authority URL (empty when `msalTenantId` is unset). */
    readonly msalAuthority: string; // case-violation-ok-legacy-back-compat: existing Env property contract across app & auth modules
    /** MSAL OAuth scopes. */
    readonly msalScopes: readonly string[]; // case-violation-ok-legacy-back-compat: existing Env property contract across app & auth modules
    /** Optional dev-only JWT sourced from `EXPO_PUBLIC_MJ_DEV_JWT` (empty in production). */
    readonly devAuthToken: string; // case-violation-ok-legacy-back-compat: existing Env property contract across app & auth modules
    /** Optional dev-only Auth0 refresh token sourced from `EXPO_PUBLIC_MJ_DEV_AUTH0_REFRESH_TOKEN`. */
    readonly devAuth0RefreshToken: string; // case-violation-ok-legacy-back-compat: existing Env property contract across app & auth modules
    /** Optional dev-only Auth0 access token sourced from `EXPO_PUBLIC_MJ_DEV_AUTH0_ACCESS_TOKEN`. */
    readonly devAuth0AccessToken: string; // case-violation-ok-legacy-back-compat: existing Env property contract across app & auth modules
    /** Optional dev-only Auth0 expiry epoch-ms sourced from `EXPO_PUBLIC_MJ_DEV_AUTH0_EXPIRES_AT_MS`. */
    readonly devAuth0ExpiresAtMs: number; // case-violation-ok-legacy-back-compat: existing Env property contract across app & auth modules
    /** Optional explicit HTTP telemetry sink endpoint (`EXPO_PUBLIC_TELEMETRY_ENDPOINT`). */
    readonly TelemetryEndpoint: string;
    /** Optional telemetry wire format (`EXPO_PUBLIC_TELEMETRY_FORMAT`: `'json'` or `'otlp'`). */
    readonly TelemetryFormat: 'json' | 'otlp';
    /** Optional explicit MJAPI base URL (`EXPO_PUBLIC_MJ_API_BASE_URL`, never derived by stripping `/graphql`). */
    readonly MjApiBaseUrl: string;
    /**
     * Explicit opt-in flag for {@link MjApiTelemetrySink} (`EXPO_PUBLIC_MJ_TELEMETRY_ENABLED`).
     * `'true'` enables posting to `<MjApiBaseUrl><TelemetryPath>`; `'false'` forces it off;
     * `''` leaves it disabled unless `EXPO_PUBLIC_MJ_TELEMETRY_PATH` is explicitly set.
     */
    readonly TelemetryMjApiEnabled: 'true' | 'false' | '';
    /** Optional relative path for MJAPI client-error telemetry (`EXPO_PUBLIC_MJ_TELEMETRY_PATH`). */
    readonly TelemetryPath: string;
}

function readTrimmed(env: MobileEnvInput, key: string): string {
    const raw = env[key];
    return typeof raw === 'string' ? raw.trim() : '';
}

function parseScopes(raw: string, fallback: readonly string[]): readonly string[] {
    if (!raw) return fallback;
    const parsed = raw
        .split(/[\s,]+/)
        .map((s) => s.trim())
        .filter((s) => s.length > 0);
    return parsed.length > 0 ? parsed : fallback;
}

/** Derives the matching `ws://` / `wss://` GraphQL subscription URL from an `http://` / `https://` endpoint. */
export function DeriveMobileWsUrl(httpUrl: string): string {
    return deriveWsUrl(httpUrl);
}

function deriveWsUrl(httpUrl: string): string {
    if (/^https:\/\//i.test(httpUrl)) {
        return httpUrl.replace(/^https:\/\//i, 'wss://');
    }
    if (/^http:\/\//i.test(httpUrl)) {
        return httpUrl.replace(/^http:\/\//i, 'ws://');
    }
    return httpUrl;
}

function parseOptionalTriStateBool(raw: string): 'true' | 'false' | '' {
    const lower = raw.toLowerCase();
    if (lower === 'true' || lower === '1' || lower === 'yes' || lower === 'on') {
        return 'true';
    }
    if (lower === 'false' || lower === '0' || lower === 'no' || lower === 'off') {
        return 'false';
    }
    return '';
}

function parseOptionalEpochMs(raw: string): number {
    if (!raw) return 0;
    const parsed = Number.parseInt(raw, 10);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
}

/**
 * Resolves the default host that reaches a developer's local machine from the running app.
 *
 * iOS Simulator shares the host network stack (`localhost`); Android emulators use `10.0.2.2`
 * to reach the host loopback interface.
 */
function defaultLocalApiHost(platformOs: string): string {
    return platformOs === 'android' ? '10.0.2.2' : 'localhost';
}

/**
 * Resolves {@link MobileEnvConfig} from an environment variable record and platform OS.
 *
 * Pure helper so configuration precedence and missing-auth diagnostics can be verified
 * deterministically in unit tests without mutating `process.env`.
 */
export function ResolveMobileEnv(
    env: MobileEnvInput = typeof process !== 'undefined' && process.env ? process.env : {},
    platformOs: string = Platform?.OS ?? 'ios',
): MobileEnvConfig {
    const localHost = readTrimmed(env, 'EXPO_PUBLIC_MJ_API_HOST') || defaultLocalApiHost(platformOs);
    const localPort = readTrimmed(env, 'EXPO_PUBLIC_MJ_API_PORT') || DEFAULT_MJ_API_PORT;
    const explicitGraphqlUrl = readTrimmed(env, 'EXPO_PUBLIC_MJ_GRAPHQL_URL');
    const graphqlUrl = explicitGraphqlUrl || `http://${localHost}:${localPort}/graphql`;
    const explicitWsUrl = readTrimmed(env, 'EXPO_PUBLIC_MJ_GRAPHQL_WS_URL');
    const graphqlWsUrl = explicitWsUrl || deriveWsUrl(graphqlUrl);

    const auth0Domain = readTrimmed(env, 'EXPO_PUBLIC_AUTH0_DOMAIN').replace(/^https?:\/\//i, '').replace(/\/+$/, '');
    const auth0ClientId = readTrimmed(env, 'EXPO_PUBLIC_AUTH0_CLIENT_ID');
    const auth0Scopes = parseScopes(readTrimmed(env, 'EXPO_PUBLIC_AUTH0_SCOPES'), DEFAULT_AUTH0_SCOPES);

    const msalTenantId = readTrimmed(env, 'EXPO_PUBLIC_MSAL_TENANT_ID');
    const msalClientId = readTrimmed(env, 'EXPO_PUBLIC_MSAL_CLIENT_ID');
    const msalAuthority = msalTenantId ? `https://login.microsoftonline.com/${msalTenantId}` : '';
    const msalScopes = parseScopes(readTrimmed(env, 'EXPO_PUBLIC_MSAL_SCOPES'), DEFAULT_MSAL_SCOPES);

    return {
        graphqlUrl,
        graphqlWsUrl,
        ExplicitGraphqlUrl: explicitGraphqlUrl,
        ExplicitGraphqlWsUrl: explicitWsUrl,
        auth0Domain,
        auth0ClientId,
        auth0Scopes,
        Auth0EndSessionOnSignOut: parseOptionalTriStateBool(readTrimmed(env, 'EXPO_PUBLIC_AUTH0_END_SESSION_ON_SIGN_OUT')) === 'true',
        msalTenantId,
        msalClientId,
        msalAuthority,
        msalScopes,
        devAuthToken: readTrimmed(env, 'EXPO_PUBLIC_MJ_DEV_JWT'),
        devAuth0RefreshToken: readTrimmed(env, 'EXPO_PUBLIC_MJ_DEV_AUTH0_REFRESH_TOKEN'),
        devAuth0AccessToken: readTrimmed(env, 'EXPO_PUBLIC_MJ_DEV_AUTH0_ACCESS_TOKEN'),
        devAuth0ExpiresAtMs: parseOptionalEpochMs(readTrimmed(env, 'EXPO_PUBLIC_MJ_DEV_AUTH0_EXPIRES_AT_MS')),
        TelemetryEndpoint: readTrimmed(env, 'EXPO_PUBLIC_TELEMETRY_ENDPOINT'),
        TelemetryFormat: readTrimmed(env, 'EXPO_PUBLIC_TELEMETRY_FORMAT').toLowerCase() === 'otlp' ? 'otlp' : 'json',
        MjApiBaseUrl: readTrimmed(env, 'EXPO_PUBLIC_MJ_API_BASE_URL'),
        TelemetryMjApiEnabled: parseOptionalTriStateBool(readTrimmed(env, 'EXPO_PUBLIC_MJ_TELEMETRY_ENABLED')),
        TelemetryPath: readTrimmed(env, 'EXPO_PUBLIC_MJ_TELEMETRY_PATH'),
    };
}

/** Returns `true` when both Auth0 domain and client ID are configured via `EXPO_PUBLIC_*`. */
export function IsAuth0Configured(config: MobileEnvConfig = Env): boolean {
    return config.auth0Domain.length > 0 && config.auth0ClientId.length > 0;
}

/** Returns `true` when both MSAL tenant ID and client ID are configured via `EXPO_PUBLIC_*`. */
export function IsMsalConfigured(config: MobileEnvConfig = Env): boolean {
    return config.msalTenantId.length > 0 && config.msalClientId.length > 0;
}

/**
 * Asserts that Auth0 environment variables are configured, throwing a clear, actionable
 * runtime error naming the required `EXPO_PUBLIC_*` keys when missing.
 */
export function AssertAuth0Configured(config: MobileEnvConfig = Env): void {
    const missing: string[] = [];
    if (!config.auth0Domain) missing.push('EXPO_PUBLIC_AUTH0_DOMAIN');
    if (!config.auth0ClientId) missing.push('EXPO_PUBLIC_AUTH0_CLIENT_ID');
    if (missing.length > 0) {
        throw new Error(
            `Auth0 sign-in is not configured. Set ${missing.join(' and ')} in packages/MobileApp/.env (see .env.example).`,
        );
    }
}

/**
 * Asserts that Microsoft Entra ID (MSAL) environment variables are configured, throwing a
 * clear, actionable runtime error naming the required `EXPO_PUBLIC_*` keys when missing.
 */
export function AssertMsalConfigured(config: MobileEnvConfig = Env): void {
    const missing: string[] = [];
    if (!config.msalTenantId) missing.push('EXPO_PUBLIC_MSAL_TENANT_ID');
    if (!config.msalClientId) missing.push('EXPO_PUBLIC_MSAL_CLIENT_ID');
    if (missing.length > 0) {
        throw new Error(
            `Microsoft sign-in is not configured. Set ${missing.join(' and ')} in packages/MobileApp/.env (see .env.example).`,
        );
    }
}

/**
 * Active runtime environment configuration for the mobile app.
 *
 * Expo inlines `process.env.EXPO_PUBLIC_*` static accesses at bundle time, so reading them
 * explicitly here guarantees Metro/Expo replaces each key in production bundles.
 */
export const Env: MobileEnvConfig = ResolveMobileEnv({
    EXPO_PUBLIC_MJ_API_HOST: process.env.EXPO_PUBLIC_MJ_API_HOST,
    EXPO_PUBLIC_MJ_API_PORT: process.env.EXPO_PUBLIC_MJ_API_PORT,
    EXPO_PUBLIC_MJ_GRAPHQL_URL: process.env.EXPO_PUBLIC_MJ_GRAPHQL_URL,
    EXPO_PUBLIC_MJ_GRAPHQL_WS_URL: process.env.EXPO_PUBLIC_MJ_GRAPHQL_WS_URL,
    EXPO_PUBLIC_AUTH0_DOMAIN: process.env.EXPO_PUBLIC_AUTH0_DOMAIN,
    EXPO_PUBLIC_AUTH0_CLIENT_ID: process.env.EXPO_PUBLIC_AUTH0_CLIENT_ID,
    EXPO_PUBLIC_AUTH0_SCOPES: process.env.EXPO_PUBLIC_AUTH0_SCOPES,
    EXPO_PUBLIC_AUTH0_END_SESSION_ON_SIGN_OUT: process.env.EXPO_PUBLIC_AUTH0_END_SESSION_ON_SIGN_OUT,
    EXPO_PUBLIC_MSAL_TENANT_ID: process.env.EXPO_PUBLIC_MSAL_TENANT_ID,
    EXPO_PUBLIC_MSAL_CLIENT_ID: process.env.EXPO_PUBLIC_MSAL_CLIENT_ID,
    EXPO_PUBLIC_MSAL_SCOPES: process.env.EXPO_PUBLIC_MSAL_SCOPES,
    EXPO_PUBLIC_MJ_DEV_JWT: process.env.EXPO_PUBLIC_MJ_DEV_JWT,
    EXPO_PUBLIC_MJ_DEV_AUTH0_REFRESH_TOKEN: process.env.EXPO_PUBLIC_MJ_DEV_AUTH0_REFRESH_TOKEN,
    EXPO_PUBLIC_MJ_DEV_AUTH0_ACCESS_TOKEN: process.env.EXPO_PUBLIC_MJ_DEV_AUTH0_ACCESS_TOKEN,
    EXPO_PUBLIC_MJ_DEV_AUTH0_EXPIRES_AT_MS: process.env.EXPO_PUBLIC_MJ_DEV_AUTH0_EXPIRES_AT_MS,
    EXPO_PUBLIC_TELEMETRY_ENDPOINT: process.env.EXPO_PUBLIC_TELEMETRY_ENDPOINT,
    EXPO_PUBLIC_TELEMETRY_FORMAT: process.env.EXPO_PUBLIC_TELEMETRY_FORMAT,
    EXPO_PUBLIC_MJ_API_BASE_URL: process.env.EXPO_PUBLIC_MJ_API_BASE_URL,
    EXPO_PUBLIC_MJ_TELEMETRY_ENABLED: process.env.EXPO_PUBLIC_MJ_TELEMETRY_ENABLED,
    EXPO_PUBLIC_MJ_TELEMETRY_PATH: process.env.EXPO_PUBLIC_MJ_TELEMETRY_PATH,
});
