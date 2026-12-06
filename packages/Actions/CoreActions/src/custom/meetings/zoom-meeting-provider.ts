import { timingSafeEqual } from 'crypto';
import type { UserInfo } from '@memberjunction/core';
import { ClassifyJoinUrl } from '@memberjunction/ai-bridge-server';
import type { MJMeetingProviderEntity } from '@memberjunction/core-entities';
import { RegisterClass, SafeJSONParse } from '@memberjunction/global';
import {
    BaseMeetingProvider,
    MeetingProviderOperationError,
    type NormalizedPlatformMeetingInput,
    type ProviderCreateMeetingOutput,
    type ProviderMeetingOwnerLookup,
} from './base-meeting-provider';
import type { ResolvedMeetingCredential } from './meeting-provider-credentials';

/** Default Zoom REST API v2 base URL. */
const DEFAULT_ZOOM_API_BASE = 'https://api.zoom.us/v2';
/** Zoom Commercial Server-to-Server OAuth token endpoint. */
const ZOOM_COMMERCIAL_OAUTH_TOKEN_URL = 'https://zoom.us/oauth/token';
/** Zoom for Government Server-to-Server OAuth token endpoint. */
const ZOOM_GOV_OAUTH_TOKEN_URL = 'https://zoomgov.com/oauth/token';
/** Per-request HTTP timeout (15s) for Zoom scheduling API calls. */
const ZOOM_REQUEST_TIMEOUT_MS = 15000;
/** Safety buffer (60s) subtracted from Zoom S2S OAuth token TTL before cache expiry. */
const ZOOM_TOKEN_SAFETY_MARGIN_MS = 60000;
/** Maximum characters captured from a Zoom error response body in thrown messages. */
const ZOOM_ERROR_DETAIL_MAX_CHARS = 500;
/** Zoom scheduled meeting type constant (2 = scheduled meeting). */
const ZOOM_SCHEDULED_MEETING_TYPE = 2;

interface ZoomTokenResponse {
    access_token?: string;
    token_type?: string;
    expires_in?: number;
}

interface ZoomDialInNumber {
    country_name?: string;
    number?: string;
    type?: string;
}

interface ZoomCreateMeetingResponse {
    id?: number | string;
    join_url?: string;
    start_url?: string;
    host_email?: string;
    settings?: {
        global_dial_in_numbers?: ZoomDialInNumber[];
    };
}

interface ZoomMeetingDetailsResponse {
    id?: number | string;
    host_email?: string;
    host_id?: string;
}

interface ZoomUserLookupResponse {
    id?: string;
    email?: string;
}

interface ZoomMeetingProviderConfig {
    apiBaseUrl?: string;
    host_user?: string;
    hostUser?: string;
    join_before_host?: boolean;
    joinBeforeHost?: boolean;
    waiting_room?: boolean;
    waitingRoom?: boolean;
}

interface ZoomCachedToken {
    accessToken: string;
    expiresAtMs: number;
    secretBytes: Buffer;
}

function buffersEqualConstantTime(a: Buffer, b: Buffer): boolean {
    if (a.length !== b.length) {
        return false;
    }
    return timingSafeEqual(a, b);
}

const zoomMeetingS2STokenCache = new Map<string, ZoomCachedToken>();

/** Clears the in-process Zoom meeting provider S2S OAuth token cache (useful in unit tests). */
export function ClearZoomMeetingTokenCache(): void {
    zoomMeetingS2STokenCache.clear();
}

function readOrgCredValue(
    values: Readonly<Record<string, string>> | undefined,
    ...keys: string[]
): string {
    if (!values) {
        return '';
    }
    for (const key of keys) {
        const candidate = values[key];
        if (typeof candidate === 'string' && candidate.trim().length > 0) {
            return candidate.trim();
        }
    }
    return '';
}

function parseProviderConfig(provider: MJMeetingProviderEntity): ZoomMeetingProviderConfig {
    const raw = provider.DefaultConfiguration;
    if (!raw || !raw.trim()) {
        return {};
    }
    const parsed = SafeJSONParse<ZoomMeetingProviderConfig>(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed;
    }
    return {};
}

function resolveTrustedZoomEndpoints(config: ZoomMeetingProviderConfig): {
    apiBase: string;
    oauthTokenUrl: string;
} {
    const rawBase = config.apiBaseUrl?.trim() || DEFAULT_ZOOM_API_BASE;
    let parsed: URL;
    try {
        parsed = new URL(rawBase);
    } catch {
        throw new MeetingProviderOperationError(
            'PROVIDER_ERROR',
            'Zoom apiBaseUrl configuration is not a valid URL.'
        );
    }
    if (parsed.protocol !== 'https:' || ClassifyJoinUrl(parsed.toString()) !== 'Zoom') {
        throw new MeetingProviderOperationError(
            'PROVIDER_ERROR',
            `Refusing to send Zoom credentials to untrusted host '${parsed.hostname}'.`
        );
    }
    const hostname = parsed.hostname.toLowerCase();
    const isGov = hostname === 'zoomgov.com' || hostname.endsWith('.zoomgov.com');
    return {
        apiBase: parsed.toString().replace(/\/+$/, ''),
        oauthTokenUrl: isGov ? ZOOM_GOV_OAUTH_TOKEN_URL : ZOOM_COMMERCIAL_OAUTH_TOKEN_URL,
    };
}

function parseRetryAfterMs(response: Response): number | undefined {
    const raw = response.headers?.get('Retry-After')?.trim();
    if (!raw) {
        return undefined;
    }
    const asSeconds = Number(raw);
    if (Number.isFinite(asSeconds) && asSeconds >= 0) {
        return Math.round(asSeconds * 1000);
    }
    const asDateMs = Date.parse(raw);
    if (Number.isFinite(asDateMs)) {
        return Math.max(0, asDateMs - Date.now());
    }
    return undefined;
}

function isRetryableStatus(status: number, isIdempotent: boolean, hasRetryAfter: boolean): boolean {
    if (status === 429) {
        return true;
    }
    if (!isIdempotent) {
        // For non-idempotent POST create, retry 503 only when Zoom explicitly signals backpressure
        // via Retry-After; do not retry ambiguous 500/502/504 gateway errors that risk duplicates.
        return status === 503 && hasRetryAfter;
    }
    return status === 500 || status === 502 || status === 503 || status === 504;
}

function formatZoomHttpError(
    actionLabel: string,
    response: Response,
    detail: string,
    isIdempotent: boolean
): MeetingProviderOperationError {
    const retryAfterMs = parseRetryAfterMs(response);
    const retryable = isRetryableStatus(response.status, isIdempotent, retryAfterMs !== undefined);
    const code =
        response.status === 401 || response.status === 403
            ? 'NOT_AUTHORIZED'
            : retryable
              ? 'TRANSIENT_FAILURE'
              : 'PROVIDER_ERROR';
    return new MeetingProviderOperationError(
        code,
        `Zoom ${actionLabel} failed (${response.status}): ${detail.slice(0, ZOOM_ERROR_DETAIL_MAX_CHARS)}`,
        {
            StatusCode: response.status,
            Retryable: retryable,
            RetryAfterMs: retryable ? retryAfterMs : undefined,
        }
    );
}

/**
 * Zoom meeting scheduling driver registered under `BaseMeetingProvider` (`ZoomMeetingProvider`).
 *
 * Supports BOTH credential modes resolved by {@link BaseMeetingProvider}:
 * - **Per-user Zoom OAuth (`UserOAuth`)**: creates meetings under `/users/me/meetings` with the
 *   calling user's own OAuth access token.
 * - **Organization-wide Server-to-Server OAuth (`OrgCredential`)**: exchanges `account_id`,
 *   `client_id`, and `client_secret` via `grant_type=account_credentials` and creates the meeting
 *   with the organizer as host (`/users/{hostEmail}/meetings`, falling back to configured
 *   `host_user` or `'me'` only when no organizer email is available).
 *
 * Teams and Google Meet links come from calendar events (`IsOnlineMeeting: true`) rather than
 * standalone platform-meeting drivers.
 */
@RegisterClass(BaseMeetingProvider, 'ZoomMeetingProvider')
export class ZoomMeetingProvider extends BaseMeetingProvider {
    public override get DriverKey(): string {
        return 'ZoomMeetingProvider';
    }

    public override get ProviderDisplayName(): string {
        return 'Zoom';
    }

    protected override ValidateCredential(
        _provider: MJMeetingProviderEntity,
        credential: ResolvedMeetingCredential
    ): boolean {
        if (credential.Mode === 'UserOAuth') {
            return Boolean(credential.UserAccessToken?.trim());
        }
        const values = credential.OrgCredentialValues;
        const accountId = readOrgCredValue(values, 'account_id', 'accountId');
        const clientId = readOrgCredValue(values, 'client_id', 'clientId');
        const clientSecret = readOrgCredValue(values, 'client_secret', 'clientSecret');
        return Boolean(accountId && clientId && clientSecret);
    }

    protected override async DoCreateMeeting(
        provider: MJMeetingProviderEntity,
        input: NormalizedPlatformMeetingInput,
        credential: ResolvedMeetingCredential,
        hostEmail: string | null,
        _contextUser: UserInfo
    ): Promise<ProviderCreateMeetingOutput> {
        const config = parseProviderConfig(provider);
        const { apiBase, oauthTokenUrl } = resolveTrustedZoomEndpoints(config);
        const accessToken = await this.getAccessToken(credential, oauthTokenUrl);

        const hostSegment = this.resolveHostPathSegment(credential, hostEmail, config);
        const joinBeforeHost = config.join_before_host ?? config.joinBeforeHost ?? true;
        const waitingRoom = config.waiting_room ?? config.waitingRoom ?? false;

        const settings: {
            join_before_host: boolean;
            waiting_room: boolean;
            meeting_invitees?: Array<{ email: string }>;
        } = {
            join_before_host: joinBeforeHost,
            waiting_room: waitingRoom,
        };
        if (input.Attendees.length > 0) {
            settings.meeting_invitees = input.Attendees.map((a) => ({ email: a.Email }));
        }

        const body = {
            topic: input.Title,
            type: ZOOM_SCHEDULED_MEETING_TYPE,
            start_time: input.StartsAt.toISOString(),
            duration: input.DurationMinutes,
            timezone: input.TimeZone,
            agenda: input.Description,
            settings,
        };

        const response = await this.performFetch(
            `${apiBase}/users/${encodeURIComponent(hostSegment)}/meetings`,
            {
                method: 'POST',
                headers: {
                    Authorization: `Bearer ${accessToken}`,
                    'Content-Type': 'application/json',
                    Accept: 'application/json',
                },
                body: JSON.stringify(body),
                signal: AbortSignal.timeout(ZOOM_REQUEST_TIMEOUT_MS),
            },
            'create meeting',
            false
        );

        if (!response.ok) {
            const detail = await response.text();
            throw formatZoomHttpError('create meeting', response, detail, false);
        }

        const data = (await response.json()) as ZoomCreateMeetingResponse;
        const dialNumbers = data.settings?.global_dial_in_numbers
            ?.map((n) => [n.country_name, n.number].filter(Boolean).join(': '))
            .filter(Boolean);

        return {
            JoinURL: data.join_url ?? '',
            ProviderMeetingID: data.id !== undefined && data.id !== null ? String(data.id) : '',
            DialInDetails: dialNumbers && dialNumbers.length > 0 ? dialNumbers.join('\n') : null,
            StartURL: data.start_url ?? null,
            HostEmail: data.host_email ?? hostEmail,
        };
    }

    protected override async DoGetMeetingOwner(
        provider: MJMeetingProviderEntity,
        providerMeetingId: string,
        credential: ResolvedMeetingCredential,
        _contextUser: UserInfo
    ): Promise<ProviderMeetingOwnerLookup> {
        const config = parseProviderConfig(provider);
        const { apiBase, oauthTokenUrl } = resolveTrustedZoomEndpoints(config);
        const accessToken = await this.getAccessToken(credential, oauthTokenUrl);

        const response = await this.performFetch(
            `${apiBase}/meetings/${encodeURIComponent(providerMeetingId)}`,
            {
                method: 'GET',
                headers: {
                    Authorization: `Bearer ${accessToken}`,
                    Accept: 'application/json',
                },
                signal: AbortSignal.timeout(ZOOM_REQUEST_TIMEOUT_MS),
            },
            'get meeting details',
            true
        );

        if (response.status === 404) {
            return { Found: false };
        }
        if (!response.ok) {
            const detail = await response.text();
            throw formatZoomHttpError('get meeting details', response, detail, true);
        }

        const data = (await response.json()) as ZoomMeetingDetailsResponse;
        const directHostEmail = data.host_email?.trim() ?? '';
        if (directHostEmail) {
            return { Found: true, HostEmail: directHostEmail };
        }

        const hostId = data.host_id?.trim() ?? '';
        if (!hostId) {
            return { Found: true, HostEmail: null };
        }

        const userResp = await this.performFetch(
            `${apiBase}/users/${encodeURIComponent(hostId)}`,
            {
                method: 'GET',
                headers: {
                    Authorization: `Bearer ${accessToken}`,
                    Accept: 'application/json',
                },
                signal: AbortSignal.timeout(ZOOM_REQUEST_TIMEOUT_MS),
            },
            'lookup meeting host',
            true
        );
        if (!userResp.ok) {
            return { Found: true, HostEmail: null };
        }
        const userData = (await userResp.json()) as ZoomUserLookupResponse;
        return { Found: true, HostEmail: userData.email?.trim() || null };
    }

    protected override async DoUpdateMeeting(
        provider: MJMeetingProviderEntity,
        providerMeetingId: string,
        input: NormalizedPlatformMeetingInput,
        credential: ResolvedMeetingCredential,
        _contextUser: UserInfo
    ): Promise<void> {
        const config = parseProviderConfig(provider);
        const { apiBase, oauthTokenUrl } = resolveTrustedZoomEndpoints(config);
        const accessToken = await this.getAccessToken(credential, oauthTokenUrl);

        const body = {
            topic: input.Title,
            type: ZOOM_SCHEDULED_MEETING_TYPE,
            start_time: input.StartsAt.toISOString(),
            duration: input.DurationMinutes,
            timezone: input.TimeZone,
            agenda: input.Description,
        };

        const response = await this.performFetch(
            `${apiBase}/meetings/${encodeURIComponent(providerMeetingId)}`,
            {
                method: 'PATCH',
                headers: {
                    Authorization: `Bearer ${accessToken}`,
                    'Content-Type': 'application/json',
                    Accept: 'application/json',
                },
                body: JSON.stringify(body),
                signal: AbortSignal.timeout(ZOOM_REQUEST_TIMEOUT_MS),
            },
            'update meeting',
            true
        );

        if (!response.ok) {
            const detail = await response.text();
            throw formatZoomHttpError('update meeting', response, detail, true);
        }
    }

    protected override async DoDeleteMeeting(
        provider: MJMeetingProviderEntity,
        providerMeetingId: string,
        credential: ResolvedMeetingCredential,
        _contextUser: UserInfo
    ): Promise<void> {
        const config = parseProviderConfig(provider);
        const { apiBase, oauthTokenUrl } = resolveTrustedZoomEndpoints(config);
        const accessToken = await this.getAccessToken(credential, oauthTokenUrl);

        const response = await this.performFetch(
            `${apiBase}/meetings/${encodeURIComponent(providerMeetingId)}`,
            {
                method: 'DELETE',
                headers: {
                    Authorization: `Bearer ${accessToken}`,
                    Accept: 'application/json',
                },
                signal: AbortSignal.timeout(ZOOM_REQUEST_TIMEOUT_MS),
            },
            'delete meeting',
            true
        );

        // 404 means the meeting is already deleted on Zoom — treat as idempotent success.
        if (!response.ok && response.status !== 404) {
            const detail = await response.text();
            throw formatZoomHttpError('delete meeting', response, detail, true);
        }
    }

    private resolveHostPathSegment(
        credential: ResolvedMeetingCredential,
        hostEmail: string | null,
        config: ZoomMeetingProviderConfig
    ): string {
        if (credential.Mode === 'UserOAuth') {
            return 'me';
        }
        if (hostEmail && hostEmail.trim().length > 0) {
            return hostEmail.trim();
        }
        const configuredHost =
            readOrgCredValue(credential.OrgCredentialValues, 'host_user', 'hostUser') ||
            config.host_user?.trim() ||
            config.hostUser?.trim() ||
            '';
        if (!configuredHost || configuredHost.toLowerCase() === 'me') {
            throw new MeetingProviderOperationError(
                'NOT_CONFIGURED',
                'Zoom Server-to-Server OAuth requires an organizer email or configured host_user (S2S tokens have no /users/me user context).'
            );
        }
        return configuredHost;
    }

    private async getAccessToken(
        credential: ResolvedMeetingCredential,
        oauthTokenUrl: string
    ): Promise<string> {
        if (credential.Mode === 'UserOAuth') {
            const token = credential.UserAccessToken?.trim();
            if (!token) {
                throw new MeetingProviderOperationError(
                    'NOT_CONFIGURED',
                    'Zoom user OAuth credential is missing an access token.'
                );
            }
            return token;
        }

        const values = credential.OrgCredentialValues;
        const accountId = readOrgCredValue(values, 'account_id', 'accountId');
        const clientId = readOrgCredValue(values, 'client_id', 'clientId');
        const clientSecret = readOrgCredValue(values, 'client_secret', 'clientSecret');
        if (!accountId || !clientId || !clientSecret) {
            throw new MeetingProviderOperationError(
                'NOT_CONFIGURED',
                'Zoom Server-to-Server OAuth credential requires account_id, client_id, and client_secret.'
            );
        }

        const cacheKey = `${oauthTokenUrl}:${accountId}:${clientId}`;
        const secretBytes = Buffer.from(clientSecret, 'utf8');
        const cached = zoomMeetingS2STokenCache.get(cacheKey);
        if (cached && cached.expiresAtMs > Date.now() && buffersEqualConstantTime(cached.secretBytes, secretBytes)) {
            return cached.accessToken;
        }

        const basic = Buffer.from(`${clientId}:${clientSecret}`).toString('base64');
        const url = `${oauthTokenUrl}?grant_type=account_credentials&account_id=${encodeURIComponent(accountId)}`;
        const response = await this.performFetch(
            url,
            {
                method: 'POST',
                headers: {
                    Authorization: `Basic ${basic}`,
                    'Content-Type': 'application/x-www-form-urlencoded',
                    Accept: 'application/json',
                },
                signal: AbortSignal.timeout(ZOOM_REQUEST_TIMEOUT_MS),
            },
            'OAuth token request',
            true
        );

        if (!response.ok) {
            const detail = await response.text();
            throw formatZoomHttpError('OAuth token request', response, detail, true);
        }

        const data = (await response.json()) as ZoomTokenResponse;
        const accessToken = data.access_token?.trim();
        if (!accessToken) {
            throw new MeetingProviderOperationError(
                'PROVIDER_ERROR',
                'Zoom OAuth token response did not include an access_token.'
            );
        }

        const ttlSeconds = typeof data.expires_in === 'number' && data.expires_in > 0 ? data.expires_in : 3600;
        const expiresAtMs = Date.now() + Math.max(0, ttlSeconds * 1000 - ZOOM_TOKEN_SAFETY_MARGIN_MS);
        zoomMeetingS2STokenCache.set(cacheKey, { accessToken, expiresAtMs, secretBytes });
        return accessToken;
    }

    private async performFetch(
        url: string,
        init: RequestInit,
        actionLabel: string,
        isIdempotent: boolean
    ): Promise<Response> {
        try {
            return await fetch(url, init);
        } catch (error) {
            throw new MeetingProviderOperationError(
                isIdempotent ? 'TRANSIENT_FAILURE' : 'PROVIDER_ERROR',
                `Zoom ${actionLabel} network failure: ${error instanceof Error ? error.message : String(error)}`,
                { Retryable: isIdempotent }
            );
        }
    }
}
