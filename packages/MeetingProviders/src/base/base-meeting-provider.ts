import { type IMetadataProvider, LogError, RunView, type UserInfo } from '@memberjunction/core';
import {
    MEETING_PROVIDER_ENTITY_NAME,
    type MJMeetingEntity,
    MJMeetingProviderEntity,
    ResolveRequiredScopesForMeetingProvider,
} from '@memberjunction/core-entities';
import { EscapeSQLString, MJGlobal, SafeJSONParse } from '@memberjunction/global';
import {
    DefaultMeetingCredentialResolver,
    type IMeetingCredentialResolver,
    type ResolvedCredentialMode,
    type ResolvedMeetingCredential,
} from './meeting-provider-credentials.js';

/** Default retry count for retryable transient provider errors (429 / 502 / 503 / 504). */
const DEFAULT_MAX_RETRY_ATTEMPTS = 3;
/** Hard upper bound on retry attempts so platform scheduling calls stay bounded. */
const HARD_MAX_RETRY_ATTEMPTS = 5;
/** Initial exponential backoff delay (1s) before retrying a transient meeting API failure. */
const DEFAULT_INITIAL_DELAY_MS = 1000;
/** Default ceiling (10s) for any single backoff sleep between transient retries. */
const DEFAULT_MAX_DELAY_MS = 10000;
/** Hard upper bound (30s) on backoff sleep per attempt, including Retry-After headers. */
const HARD_MAX_DELAY_MS = 30000;
/** Exponential backoff factor (2x) between consecutive transient retry attempts. */
const DEFAULT_BACKOFF_MULTIPLIER = 2;
/** Default timezone applied when caller does not supply an IANA timezone string. */
const DEFAULT_MEETING_TIMEZONE = 'UTC';
/** Upper bound on upstream provider error text written to server-side logs (never returned to callers). */
const MAX_SERVER_LOG_ERROR_CHARS = 500;

/** Machine-readable error categories returned by {@link MeetingProviderOperationError}. */
export type MeetingProviderErrorCode =
    | 'INVALID_INPUT'
    | 'NOT_CONFIGURED'
    | 'UNSUPPORTED_PROVIDER'
    | 'NOT_AUTHORIZED'
    | 'TRANSIENT_FAILURE'
    | 'PROVIDER_ERROR';

/**
 * Structured error thrown by {@link BaseMeetingProvider} and its concrete drivers.
 */
export class MeetingProviderOperationError extends Error {
    public readonly Code: MeetingProviderErrorCode;
    public readonly StatusCode?: number;
    public readonly Retryable: boolean;
    public readonly RetryAfterMs?: number;

    constructor(
        code: MeetingProviderErrorCode,
        message: string,
        options?: {
            StatusCode?: number;
            Retryable?: boolean;
            RetryAfterMs?: number;
        }
    ) {
        super(message);
        this.name = 'MeetingProviderOperationError';
        this.Code = code;
        this.StatusCode = options?.StatusCode;
        this.Retryable = options?.Retryable ?? code === 'TRANSIENT_FAILURE';
        this.RetryAfterMs = options?.RetryAfterMs;
    }
}

/** Attendee metadata supplied when creating or updating a platform meeting. */
export interface PlatformMeetingAttendee {
    Email: string;
    FullName?: string | null;
}

/** Caller input for creating or updating a meeting on a registered `MJ: Meeting Providers` platform. */
export interface PlatformMeetingInput {
    /** Human-readable meeting subject / topic. */
    Title: string;
    /** Scheduled start timestamp. */
    StartsAt: Date;
    /** Scheduled end timestamp (must be strictly after `StartsAt`). */
    EndsAt: Date;
    /** Optional IANA timezone string (defaults to `'UTC'`). */
    TimeZone?: string | null;
    /** Optional meeting description / agenda. */
    Description?: string | null;
    /**
     * Optional explicit organizer/host email under organization-wide credentials.
     * Non-Owner callers may only specify their own email address (case-insensitive) to prevent
     * cross-user host impersonation under shared org credentials.
     */
    HostEmail?: string | null;
    /** Optional attendee list. */
    Attendees?: readonly PlatformMeetingAttendee[];
    /** Optional polymorphic source entity ID for provenance linking (e.g. CRM or Task record). */
    SourceEntityID?: string | null;
    /** Optional polymorphic source record ID paired with `SourceEntityID`. */
    SourceRecordID?: string | null;
    /** Optional meeting access policy (native MJ Meet provider). */
    AccessPolicy?: MJMeetingEntity['AccessPolicy'] | null;
    /** Optional waiting-room enforcement flag (native MJ Meet provider). */
    WaitingRoomEnabled?: boolean | null;
    /** Optional recording policy (native MJ Meet provider). */
    RecordingPolicy?: MJMeetingEntity['RecordingPolicy'] | null;
    /** Optional phone dial-in toggle (native MJ Meet provider). */
    AllowPhoneDialIn?: boolean | null;
    /** Optional `MJ: Phone Numbers.ID` for dial-in (native MJ Meet provider). */
    DialInPhoneNumberID?: string | null;
    /** Optional E.164 phone number string for formatting one-tap `tel:` dial-in details. */
    DialInPhoneNumber?: string | null;
    /** Optional numeric dial-in PIN code (6–20 digits). */
    DialInCode?: string | null;
    /** Optional public base URL prefix for formatting `/meet/<JoinCode>` links. */
    BaseUrl?: string | null;
}

/** Validated and normalized meeting input passed by {@link BaseMeetingProvider} to driver subclasses. */
export interface NormalizedPlatformMeetingInput {
    Title: string;
    StartsAt: Date;
    EndsAt: Date;
    DurationMinutes: number;
    TimeZone: string;
    Description: string;
    Attendees: readonly PlatformMeetingAttendee[];
    SourceEntityID: string | null;
    SourceRecordID: string | null;
    AccessPolicy: MJMeetingEntity['AccessPolicy'] | null;
    WaitingRoomEnabled: boolean | null;
    RecordingPolicy: MJMeetingEntity['RecordingPolicy'] | null;
    AllowPhoneDialIn: boolean | null;
    DialInPhoneNumberID: string | null;
    DialInPhoneNumber: string | null;
    DialInCode: string | null;
    BaseUrl: string | null;
}

/** Detailed meeting projection returned by {@link BaseMeetingProvider.GetMeeting}. */
export interface PlatformMeetingDetails {
    ProviderMeetingID: string;
    MeetingProviderID: string;
    Title: string;
    Description: string | null;
    Status: MJMeetingEntity['Status'];
    JoinURL: string;
    JoinCode: string | null;
    DialInDetails: string | null;
    DialInTelUri: string | null;
    StartsAt: Date | null;
    EndsAt: Date | null;
    HostUserID: string | null;
    SourceEntityID: string | null;
    SourceRecordID: string | null;
    AccessPolicy: MJMeetingEntity['AccessPolicy'] | null;
    WaitingRoomEnabled: boolean;
    RecordingPolicy: MJMeetingEntity['RecordingPolicy'] | null;
}

/** Narrow provider-specific ownership lookup result returned by {@link BaseMeetingProvider.DoGetMeetingOwner}. */
export type ProviderMeetingOwnerLookup =
    | { Found: false }
    | { Found: true; HostEmail: string | null };

/** Narrow provider-specific output returned by {@link BaseMeetingProvider.DoCreateMeeting}. */
export interface ProviderCreateMeetingOutput {
    JoinURL: string;
    ProviderMeetingID: string;
    DialInDetails?: string | null;
    StartURL?: string | null;
    HostEmail?: string | null;
}

/** Normalized result returned by {@link BaseMeetingProvider.CreateMeeting} and {@link CreatePlatformMeeting}. */
export interface PlatformMeetingResult {
    /** The link attendees join by. */
    JoinURL: string;
    /** The platform's own identifier for the meeting, persisted for later updates or cancellation. */
    ProviderMeetingID: string;
    /** Dial-in numbers and codes, when supplied by the platform. */
    DialInDetails: string | null;
    /** Optional host start URL when supplied by the platform. */
    StartURL?: string | null;
    /** `MJ: Meeting Providers.ID` used to schedule the meeting. */
    MeetingProviderID: string;
    /** Credential mode used (`UserOAuth` preferred over `OrgCredential`). */
    CredentialMode: ResolvedCredentialMode;
    /** Effective host email when known (primarily under `OrgCredential`). */
    HostEmail?: string | null;
}

/** Bounded exponential-backoff retry configuration for transient meeting API failures. */
export interface PlatformMeetingRetryOptions {
    /** Maximum attempts including the initial call (default 3, hard-capped at 5). */
    MaxAttempts?: number;
    /** Initial backoff delay in ms (default 1000). */
    InitialDelayMs?: number;
    /** Maximum backoff delay in ms (default 10000, hard-capped at 30000). */
    MaxDelayMs?: number;
    /** Exponential backoff multiplier (default 2). */
    BackoffMultiplier?: number;
    /** Injectable sleep function for deterministic unit tests. */
    SleepFn?: (ms: number) => Promise<void>;
}

/** Options accepted by {@link BaseMeetingProvider} operations and top-level scheduling helpers. */
export interface PlatformMeetingOperationOptions {
    /** Injectable credential resolver (defaults to {@link DefaultMeetingCredentialResolver}). */
    CredentialResolver?: IMeetingCredentialResolver;
    /** Optional retry tuning for transient provider errors. */
    Retry?: PlatformMeetingRetryOptions;
    /** Optional trusted AI Agent ID for polymorphic connected-account binding checks. */
    AgentId?: string | null;
    /** Optional trusted Application ID for polymorphic connected-account binding checks. */
    ApplicationId?: string | null;
    /** Optional OAuth scopes required for this meeting operation. */
    RequiredScopes?: readonly string[];
    /** When true, require an explicit enabled `MJ: User Connected Account Bindings` row (fail-closed on 0 bindings). */
    RequireExplicitBinding?: boolean;
    /** Optional explicit `MJ: Meeting Provider Accounts.ID` supplying org-wide credentials. */
    MeetingProviderAccountID?: string | null;
    /** Optional per-request metadata provider (avoids global provider fallback). */
    MetadataProvider?: IMetadataProvider;
}

/** Selector identifying which `MJ: Meeting Providers` row to invoke. */
export interface MeetingProviderSelector {
    /** Explicit `MJ: Meeting Providers.ID`. */
    MeetingProviderID?: string | null;
    /** Explicit `MJ: Meeting Providers.Code` (for example `'Zoom'`). */
    MeetingProviderCode?: string | null;
}

function defaultSleep(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

function normalizeEmail(email: string | null | undefined): string | null {
    const trimmed = email?.trim().toLowerCase() ?? '';
    return trimmed.length > 0 ? trimmed : null;
}

/**
 * Abstract base class for platform meeting scheduling drivers (`MJ: Meeting Providers.MeetingDriverClass`).
 *
 * Owns every cross-provider concern per the base-class rule:
 * - Authenticated caller validation and input normalization (`Title`, `StartsAt < EndsAt`, `TimeZone`).
 * - Dual-mode credential resolution via {@link IMeetingCredentialResolver} (per-user OAuth FIRST,
 *   organization-wide credential SECOND).
 * - Organizer-as-host resolution and anti-impersonation enforcement under organization-wide credentials.
 * - Bounded exponential-backoff retries on retryable transient errors (`429` / `502` / `503` / `504`).
 * - Consistent {@link MeetingProviderOperationError} classification.
 *
 * Concrete subclasses (such as {@link ZoomMeetingProvider}) implement only the platform-specific
 * credential check and HTTP calls (`DoCreateMeeting`, `DoUpdateMeeting`, `DoDeleteMeeting`).
 */
export abstract class BaseMeetingProvider {
    /** ClassFactory registration key (e.g. `'ZoomMeetingProvider'`). */
    public abstract get DriverKey(): string;

    /** Human-readable provider display name (e.g. `'Zoom'`). */
    public abstract get ProviderDisplayName(): string;

    /**
     * Whether this meeting provider requires external OAuth or organization credentials
     * (defaults to `true`; native providers such as `MJMeetProvider` override to `false`).
     */
    public get RequiresProviderCredentials(): boolean {
        return true;
    }

    /**
     * Subclass check verifying that the resolved credential contains the fields required to call
     * the platform API (e.g. `UserAccessToken` for `UserOAuth`, or `client_id` / `client_secret` /
     * `account_id` for `OrgCredential`).
     */
    // case-violation-ok-legacy-back-compat: Published protected extension point — renaming breaks external subclasses
    protected abstract ValidateCredential(
        provider: MJMeetingProviderEntity,
        credential: ResolvedMeetingCredential
    ): boolean;

    /** Platform-specific create call. */
    // case-violation-ok-legacy-back-compat: Published protected extension point — renaming breaks external subclasses
    protected abstract DoCreateMeeting(
        provider: MJMeetingProviderEntity,
        input: NormalizedPlatformMeetingInput,
        credential: ResolvedMeetingCredential,
        hostEmail: string | null,
        contextUser: UserInfo,
        metadataProvider?: IMetadataProvider
    ): Promise<ProviderCreateMeetingOutput>;

    /**
     * Optional platform-specific read call returning normalized details for an existing meeting.
     * Defaults to returning `null` for providers that do not support direct meeting lookup.
     */
    protected async DoGetMeeting(
        _provider: MJMeetingProviderEntity,
        _providerMeetingId: string,
        _credential: ResolvedMeetingCredential,
        _contextUser: UserInfo,
        _metadataProvider?: IMetadataProvider
    ): Promise<PlatformMeetingDetails | null> {
        return null;
    }

    /**
     * Platform-specific lookup returning the meeting's authoritative host email for base-class
     * ownership verification before `DoUpdateMeeting` / `DoDeleteMeeting` under `OrgCredential`.
     */
    // case-violation-ok-legacy-back-compat: Published protected extension point — renaming breaks external subclasses
    protected abstract DoGetMeetingOwner(
        provider: MJMeetingProviderEntity,
        providerMeetingId: string,
        credential: ResolvedMeetingCredential,
        contextUser: UserInfo,
        metadataProvider?: IMetadataProvider
    ): Promise<ProviderMeetingOwnerLookup>;

    /** Platform-specific update call. */
    // case-violation-ok-legacy-back-compat: Published protected extension point — renaming breaks external subclasses
    protected abstract DoUpdateMeeting(
        provider: MJMeetingProviderEntity,
        providerMeetingId: string,
        input: NormalizedPlatformMeetingInput,
        credential: ResolvedMeetingCredential,
        contextUser: UserInfo,
        metadataProvider?: IMetadataProvider
    ): Promise<void>;

    /** Platform-specific delete/cancel call (implementations should treat 404 as idempotent success). */
    // case-violation-ok-legacy-back-compat: Published protected extension point — renaming breaks external subclasses
    protected abstract DoDeleteMeeting(
        provider: MJMeetingProviderEntity,
        providerMeetingId: string,
        credential: ResolvedMeetingCredential,
        contextUser: UserInfo,
        metadataProvider?: IMetadataProvider
    ): Promise<void>;

    /**
     * Returns `true` when this provider is ready for `contextUser` — immediately `true` for
     * active native providers with `RequiresProviderCredentials === false`, or when either a
     * valid per-user OAuth connection or organization-wide credential resolves.
     */
    public async IsConfigured(
        provider: MJMeetingProviderEntity,
        contextUser: UserInfo,
        options?: PlatformMeetingOperationOptions
    ): Promise<boolean> {
        if (!contextUser || !contextUser.ID?.trim() || !provider.IsActive) {
            return false;
        }
        if (!this.RequiresProviderCredentials) {
            return true;
        }
        const resolver = options?.CredentialResolver ?? new DefaultMeetingCredentialResolver('MeetingProvider');
        const credential = await resolver.ResolveForProvider(provider, contextUser, {
            AgentId: options?.AgentId,
            ApplicationId: options?.ApplicationId,
            RequiredScopes:
                options?.RequiredScopes ??
                ResolveRequiredScopesForMeetingProvider(
                    provider.ConnectedAccountProvider ?? provider.Code ?? provider.Name,
                    'CreateMeeting'
                ),
            RequireExplicitBinding: options?.RequireExplicitBinding,
            MeetingProviderAccountID: options?.MeetingProviderAccountID,
            Provider: options?.MetadataProvider,
        });
        if (!credential) {
            return false;
        }
        return this.ValidateCredential(provider, credential);
    }

    /**
     * Creates a meeting on the platform using per-user OAuth first or the organization-wide
     * credential second (creating the meeting with the organizer as host).
     */
    public async CreateMeeting(
        provider: MJMeetingProviderEntity,
        input: PlatformMeetingInput,
        contextUser: UserInfo,
        options?: PlatformMeetingOperationOptions
    ): Promise<PlatformMeetingResult> {
        this.assertAuthenticatedUser(contextUser);
        this.assertActiveProvider(provider);
        const normalized = this.normalizeMeetingInput(input);
        const credential = await this.resolveRequiredCredential(provider, contextUser, options);
        const hostEmail = this.resolveAuthorizedHostEmail(input, credential, contextUser);

        const created = await this.executeWithRetry(
            () =>
                this.DoCreateMeeting(
                    provider,
                    normalized,
                    credential,
                    hostEmail,
                    contextUser,
                    options?.MetadataProvider
                ),
            options?.Retry
        );

        const joinUrl = created.JoinURL?.trim() ?? '';
        const providerMeetingId = created.ProviderMeetingID?.trim() ?? '';
        if (!joinUrl || !providerMeetingId) {
            throw new MeetingProviderOperationError(
                'PROVIDER_ERROR',
                `${this.ProviderDisplayName} returned an incomplete meeting payload (missing JoinURL or ProviderMeetingID).`
            );
        }

        const effectiveHostEmail = created.HostEmail?.trim() || hostEmail;
        const verifiedCallerEmails = this.collectVerifiedCallerEmails(contextUser, credential);
        const effectiveHostLower = normalizeEmail(effectiveHostEmail);
        // F26: Never return host-start secret StartURL when an Owner creates a meeting for another host.
        const isCallerTheHost =
            credential.Mode === 'Native' ||
            credential.Mode === 'UserOAuth' ||
            (effectiveHostLower !== null && verifiedCallerEmails.has(effectiveHostLower));

        return {
            JoinURL: joinUrl,
            ProviderMeetingID: providerMeetingId,
            DialInDetails: created.DialInDetails?.trim() || null,
            StartURL: isCallerTheHost ? (created.StartURL?.trim() || null) : null,
            MeetingProviderID: provider.ID,
            CredentialMode: credential.Mode,
            HostEmail: effectiveHostEmail,
        };
    }

    /**
     * Retrieves an existing meeting from the platform when supported by the provider driver.
     */
    public async GetMeeting(
        provider: MJMeetingProviderEntity,
        providerMeetingId: string,
        contextUser: UserInfo,
        options?: PlatformMeetingOperationOptions
    ): Promise<PlatformMeetingDetails | null> {
        this.assertAuthenticatedUser(contextUser);
        this.assertActiveProvider(provider);
        const cleanId = this.normalizeProviderMeetingId(providerMeetingId);
        const credential = await this.resolveRequiredCredential(provider, contextUser, options);
        return this.executeWithRetry(
            () => this.DoGetMeeting(provider, cleanId, credential, contextUser, options?.MetadataProvider),
            options?.Retry
        );
    }

    /**
     * Updates an existing meeting on the platform when its time, title, or agenda changes.
     */
    public async UpdateMeeting(
        provider: MJMeetingProviderEntity,
        providerMeetingId: string,
        input: PlatformMeetingInput,
        contextUser: UserInfo,
        options?: PlatformMeetingOperationOptions
    ): Promise<void> {
        this.assertAuthenticatedUser(contextUser);
        this.assertActiveProvider(provider);
        const cleanId = this.normalizeProviderMeetingId(providerMeetingId);
        const normalized = this.normalizeMeetingInput(input);
        const credential = await this.resolveRequiredCredential(provider, contextUser, options);
        await this.assertCallerCanMutateMeeting(
            provider,
            cleanId,
            credential,
            contextUser,
            'update',
            options?.Retry,
            options?.MetadataProvider
        );

        await this.executeWithRetry(
            () =>
                this.DoUpdateMeeting(
                    provider,
                    cleanId,
                    normalized,
                    credential,
                    contextUser,
                    options?.MetadataProvider
                ),
            options?.Retry
        );
    }

    /**
     * Cancels/deletes an existing meeting on the platform.
     */
    public async DeleteMeeting(
        provider: MJMeetingProviderEntity,
        providerMeetingId: string,
        contextUser: UserInfo,
        options?: PlatformMeetingOperationOptions
    ): Promise<void> {
        this.assertAuthenticatedUser(contextUser);
        this.assertActiveProvider(provider);
        const cleanId = this.normalizeProviderMeetingId(providerMeetingId);
        const credential = await this.resolveRequiredCredential(provider, contextUser, options);
        const stillExists = await this.assertCallerCanMutateMeeting(
            provider,
            cleanId,
            credential,
            contextUser,
            'delete',
            options?.Retry,
            options?.MetadataProvider
        );
        if (!stillExists) {
            return;
        }

        await this.executeWithRetry(
            () =>
                this.DoDeleteMeeting(
                    provider,
                    cleanId,
                    credential,
                    contextUser,
                    options?.MetadataProvider
                ),
            options?.Retry
        );
    }

    /**
     * Parses `provider.DefaultConfiguration` JSON safely into a typed config object (F26 consolidation).
     */
    // case-violation-ok-legacy-back-compat: Published protected extension point — renaming breaks external subclasses
    protected ParseProviderConfig<TConfig extends object>(provider: MJMeetingProviderEntity): TConfig {
        const raw = provider.DefaultConfiguration;
        if (!raw || !raw.trim()) {
            return {} as TConfig;
        }
        const parsed = SafeJSONParse<TConfig>(raw);
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
            return parsed;
        }
        return {} as TConfig;
    }

    /**
     * Reads the first non-empty key from an org-credential values map (F26 consolidation).
     */
    // case-violation-ok-legacy-back-compat: Published protected extension point — renaming breaks external subclasses
    protected ReadOrgCredentialValue(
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

    /**
     * Parses HTTP `Retry-After` (delta seconds or HTTP-date) into milliseconds (F26 consolidation).
     */
    // case-violation-ok-legacy-back-compat: Published protected extension point — renaming breaks external subclasses
    protected ParseRetryAfterMs(response: Response): number | undefined {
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

    /**
     * Classifies whether an upstream HTTP error status is safe to retry (F26 consolidation).
     * Non-idempotent creates retry `429` or `503` with explicit `Retry-After` only.
     */
    // case-violation-ok-legacy-back-compat: Published protected extension point — renaming breaks external subclasses
    protected IsRetryableHttpStatus(
        status: number,
        isIdempotent: boolean,
        hasRetryAfter: boolean
    ): boolean {
        if (status === 429) {
            return true;
        }
        if (!isIdempotent) {
            return status === 503 && hasRetryAfter;
        }
        return status === 500 || status === 502 || status === 503 || status === 504;
    }

    /**
     * Logs sanitized upstream provider error text server-side and returns a caller-safe
     * {@link MeetingProviderOperationError} with no raw upstream body leakage (F26).
     */
    // case-violation-ok-legacy-back-compat: Published protected extension point — renaming breaks external subclasses
    protected BuildSanitizedHttpError(
        actionLabel: string,
        response: Response,
        rawDetail: string,
        isIdempotent: boolean
    ): MeetingProviderOperationError {
        const retryAfterMs = this.ParseRetryAfterMs(response);
        const retryable = this.IsRetryableHttpStatus(response.status, isIdempotent, retryAfterMs !== undefined);
        const code =
            response.status === 401 || response.status === 403
                ? 'NOT_AUTHORIZED'
                : retryable
                  ? 'TRANSIENT_FAILURE'
                  : 'PROVIDER_ERROR';

        const sanitizedLogDetail = rawDetail
            .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [REDACTED]')
            .slice(0, MAX_SERVER_LOG_ERROR_CHARS);
        LogError(
            `${this.ProviderDisplayName} ${actionLabel} failed (HTTP ${response.status}): ${sanitizedLogDetail}`
        );

        return new MeetingProviderOperationError(
            code,
            `${this.ProviderDisplayName} ${actionLabel} failed (HTTP ${response.status}).`,
            {
                StatusCode: response.status,
                Retryable: retryable,
                RetryAfterMs: retryable ? retryAfterMs : undefined,
            }
        );
    }

    /**
     * Executes a provider `fetch` call and translates network errors into a classified
     * {@link MeetingProviderOperationError} (F26 consolidation).
     */
    // case-violation-ok-legacy-back-compat: Published protected extension point — renaming breaks external subclasses
    protected async PerformProviderFetch(
        url: string,
        init: RequestInit,
        actionLabel: string,
        isIdempotent: boolean
    ): Promise<Response> {
        try {
            return await fetch(url, init);
        } catch (error) {
            LogError(
                `${this.ProviderDisplayName} ${actionLabel} network failure: ${
                    error instanceof Error ? error.message : String(error)
                }`
            );
            throw new MeetingProviderOperationError(
                isIdempotent ? 'TRANSIENT_FAILURE' : 'PROVIDER_ERROR',
                `${this.ProviderDisplayName} ${actionLabel} failed due to a network error.`,
                { Retryable: isIdempotent }
            );
        }
    }

    private collectVerifiedCallerEmails(
        contextUser: UserInfo,
        credential: ResolvedMeetingCredential
    ): Set<string> {
        const emails = new Set<string>();
        const callerEmail = normalizeEmail(contextUser.Email);
        if (callerEmail) {
            emails.add(callerEmail);
        }
        for (const extEmail of credential.VerifiedExternalEmails ?? []) {
            const normalized = normalizeEmail(extEmail);
            if (normalized) {
                emails.add(normalized);
            }
        }
        return emails;
    }

    private assertAuthenticatedUser(contextUser: UserInfo): void {
        if (!contextUser || !contextUser.ID?.trim()) {
            throw new MeetingProviderOperationError(
                'NOT_AUTHORIZED',
                'An authenticated ContextUser is required to manage platform meetings.'
            );
        }
    }

    private assertActiveProvider(provider: MJMeetingProviderEntity): void {
        if (!provider || !provider.IsActive) {
            throw new MeetingProviderOperationError(
                'UNSUPPORTED_PROVIDER',
                `Meeting provider '${provider?.Name ?? 'unknown'}' is inactive or unavailable.`
            );
        }
    }

    private normalizeProviderMeetingId(providerMeetingId: string): string {
        const trimmed = (providerMeetingId ?? '').trim();
        if (!trimmed) {
            throw new MeetingProviderOperationError(
                'INVALID_INPUT',
                'ProviderMeetingID must be a non-empty string.'
            );
        }
        return trimmed;
    }

    private normalizeMeetingInput(input: PlatformMeetingInput): NormalizedPlatformMeetingInput {
        const title = (input?.Title ?? '').trim();
        if (!title) {
            throw new MeetingProviderOperationError(
                'INVALID_INPUT',
                'Meeting Title is required.'
            );
        }

        const startsAt = input.StartsAt instanceof Date ? input.StartsAt : new Date(input.StartsAt);
        const endsAt = input.EndsAt instanceof Date ? input.EndsAt : new Date(input.EndsAt);
        if (!Number.isFinite(startsAt.getTime()) || !Number.isFinite(endsAt.getTime())) {
            throw new MeetingProviderOperationError(
                'INVALID_INPUT',
                'Meeting StartsAt and EndsAt must be valid dates.'
            );
        }

        const durationMs = endsAt.getTime() - startsAt.getTime();
        if (durationMs <= 0) {
            throw new MeetingProviderOperationError(
                'INVALID_INPUT',
                'Meeting EndsAt must be strictly after StartsAt.'
            );
        }

        const durationMinutes = Math.max(1, Math.round(durationMs / 60000));
        const timeZone = (input.TimeZone ?? '').trim() || DEFAULT_MEETING_TIMEZONE;
        this.assertValidTimeZone(timeZone);
        const description = (input.Description ?? '').trim();
        const attendees = (input.Attendees ?? [])
            .filter((a) => Boolean(a && typeof a.Email === 'string' && a.Email.trim().length > 0))
            .map((a) => ({
                Email: a.Email.trim(),
                FullName: a.FullName?.trim() || null,
            }));

        return {
            Title: title,
            StartsAt: startsAt,
            EndsAt: endsAt,
            DurationMinutes: durationMinutes,
            TimeZone: timeZone,
            Description: description,
            Attendees: attendees,
            SourceEntityID: input.SourceEntityID?.trim() || null,
            SourceRecordID: input.SourceRecordID?.trim() || null,
            AccessPolicy: input.AccessPolicy ?? null,
            WaitingRoomEnabled: typeof input.WaitingRoomEnabled === 'boolean' ? input.WaitingRoomEnabled : null,
            RecordingPolicy: input.RecordingPolicy ?? null,
            AllowPhoneDialIn: typeof input.AllowPhoneDialIn === 'boolean' ? input.AllowPhoneDialIn : null,
            DialInPhoneNumberID: input.DialInPhoneNumberID?.trim() || null,
            DialInPhoneNumber: input.DialInPhoneNumber?.trim() || null,
            DialInCode: input.DialInCode?.trim() || null,
            BaseUrl: input.BaseUrl?.trim() || null,
        };
    }

    private async resolveRequiredCredential(
        provider: MJMeetingProviderEntity,
        contextUser: UserInfo,
        options?: PlatformMeetingOperationOptions
    ): Promise<ResolvedMeetingCredential> {
        if (!this.RequiresProviderCredentials) {
            return {
                Mode: 'Native',
                Provider: provider,
            };
        }
        const resolver = options?.CredentialResolver ?? new DefaultMeetingCredentialResolver('MeetingProvider');
        const credential = await resolver.ResolveForProvider(provider, contextUser, {
            AgentId: options?.AgentId,
            ApplicationId: options?.ApplicationId,
            RequiredScopes:
                options?.RequiredScopes ??
                ResolveRequiredScopesForMeetingProvider(
                    provider.ConnectedAccountProvider ?? provider.Code ?? provider.Name,
                    'CreateMeeting'
                ),
            RequireExplicitBinding: options?.RequireExplicitBinding,
            MeetingProviderAccountID: options?.MeetingProviderAccountID,
            Provider: options?.MetadataProvider,
        });
        if (!credential || !this.ValidateCredential(provider, credential)) {
            throw new MeetingProviderOperationError(
                'NOT_CONFIGURED',
                `${this.ProviderDisplayName} has neither a connected user account nor a valid organization-wide credential configured.`
            );
        }
        return credential;
    }

    private assertValidTimeZone(timeZone: string): void {
        try {
            new Intl.DateTimeFormat(undefined, { timeZone });
        } catch {
            throw new MeetingProviderOperationError(
                'INVALID_INPUT',
                `Invalid IANA TimeZone '${timeZone}'.`
            );
        }
    }

    /**
     * Enforces host ownership fail-closed before update or delete under `OrgCredential` so a
     * non-Owner caller cannot modify or cancel another user's meeting across the org account.
     * Returns `false` only when `operation === 'delete'` and the meeting is already absent (404).
     */
    private async assertCallerCanMutateMeeting(
        provider: MJMeetingProviderEntity,
        providerMeetingId: string,
        credential: ResolvedMeetingCredential,
        contextUser: UserInfo,
        operation: 'update' | 'delete',
        retryOptions?: PlatformMeetingRetryOptions,
        metadataProvider?: IMetadataProvider
    ): Promise<boolean> {
        if (credential.Mode !== 'OrgCredential' || contextUser.Type?.trim() === 'Owner') {
            return true;
        }

        const callerEmail = normalizeEmail(contextUser.Email);
        if (!callerEmail) {
            throw new MeetingProviderOperationError(
                'NOT_AUTHORIZED',
                `Non-Owner callers must have an authenticated email address to ${operation} a meeting under organization-wide credentials.`
            );
        }

        const ownerLookup = await this.executeWithRetry(
            () =>
                this.DoGetMeetingOwner(
                    provider,
                    providerMeetingId,
                    credential,
                    contextUser,
                    metadataProvider
                ),
            retryOptions
        );

        if (!ownerLookup.Found) {
            if (operation === 'delete') {
                return false;
            }
            throw new MeetingProviderOperationError(
                'NOT_AUTHORIZED',
                `Cannot ${operation} platform meeting '${providerMeetingId}' because host ownership could not be verified.`
            );
        }

        const hostEmail = normalizeEmail(ownerLookup.HostEmail);
        if (!hostEmail || hostEmail !== callerEmail) {
            throw new MeetingProviderOperationError(
                'NOT_AUTHORIZED',
                `Caller is not the host of platform meeting '${providerMeetingId}' and cannot ${operation} it under organization-wide credentials.`
            );
        }

        return true;
    }

    /**
     * Resolves the organizer host email. Under `OrgCredential`, non-Owner callers MUST have a
     * non-empty authenticated email and cannot schedule on behalf of a different host email.
     */
    private resolveAuthorizedHostEmail(
        input: PlatformMeetingInput,
        credential: ResolvedMeetingCredential,
        contextUser: UserInfo
    ): string | null {
        const requestedHost = normalizeEmail(input.HostEmail);
        const callerEmail = normalizeEmail(contextUser.Email);

        if (credential.Mode === 'Native' || credential.Mode === 'UserOAuth') {
            return callerEmail ?? requestedHost;
        }

        if (contextUser.Type?.trim() === 'Owner') {
            return requestedHost ?? callerEmail;
        }

        if (!callerEmail) {
            throw new MeetingProviderOperationError(
                'NOT_AUTHORIZED',
                'Non-Owner callers must have an authenticated email address to create a meeting under organization-wide credentials.'
            );
        }

        if (requestedHost && requestedHost !== callerEmail) {
            throw new MeetingProviderOperationError(
                'NOT_AUTHORIZED',
                'Non-Owner callers cannot create an organization-credential meeting on behalf of another host email.'
            );
        }

        return callerEmail;
    }

    private async executeWithRetry<T>(
        operation: () => Promise<T>,
        retryOptions?: PlatformMeetingRetryOptions
    ): Promise<T> {
        const maxAttempts = Math.min(
            HARD_MAX_RETRY_ATTEMPTS,
            Math.max(1, Math.floor(retryOptions?.MaxAttempts ?? DEFAULT_MAX_RETRY_ATTEMPTS))
        );
        const initialDelayMs = Math.max(0, Math.floor(retryOptions?.InitialDelayMs ?? DEFAULT_INITIAL_DELAY_MS));
        const maxDelayMs = Math.min(
            HARD_MAX_DELAY_MS,
            Math.max(initialDelayMs, Math.floor(retryOptions?.MaxDelayMs ?? DEFAULT_MAX_DELAY_MS))
        );
        const multiplier = Math.max(1, retryOptions?.BackoffMultiplier ?? DEFAULT_BACKOFF_MULTIPLIER);
        const sleepFn = retryOptions?.SleepFn ?? defaultSleep;

        let lastError: unknown;
        for (let attempt = 1; attempt <= maxAttempts; attempt++) {
            try {
                return await operation();
            } catch (error) {
                lastError = error;
                const isRetryable =
                    error instanceof MeetingProviderOperationError && error.Retryable;
                if (!isRetryable || attempt >= maxAttempts) {
                    throw error;
                }

                const computedDelay = Math.min(
                    maxDelayMs,
                    Math.round(initialDelayMs * Math.pow(multiplier, attempt - 1))
                );
                const delayMs =
                    error.RetryAfterMs !== undefined && Number.isFinite(error.RetryAfterMs)
                        ? Math.min(HARD_MAX_DELAY_MS, Math.max(0, Math.floor(error.RetryAfterMs)))
                        : computedDelay;
                if (delayMs > 0) {
                    await sleepFn(delayMs);
                }
            }
        }

        throw lastError;
    }
}

/**
 * Instantiates a {@link BaseMeetingProvider} subclass registered in `MJGlobal.ClassFactory`
 * under `driverClass`, or returns `null` (logging an error) if none is registered.
 */
export function ResolveMeetingProviderDriver(
    driverClass: string | null | undefined
): BaseMeetingProvider | null {
    const trimmed = (driverClass ?? '').trim();
    if (!trimmed) {
        return null;
    }
    try {
        const driver = MJGlobal.Instance.ClassFactory.CreateInstance<BaseMeetingProvider>(
            BaseMeetingProvider,
            trimmed
        );
        if (!driver) {
            LogError(`No BaseMeetingProvider driver is registered as '${trimmed}'.`);
        }
        return driver ?? null;
    } catch (error) {
        LogError(
            `BaseMeetingProvider driver '${trimmed}' could not be created: ${error instanceof Error ? error.message : String(error)}`
        );
        return null;
    }
}

/**
 * Loads an active `MJ: Meeting Providers` row by `MeetingProviderID` or `MeetingProviderCode`
 * for platform meeting scheduling.
 */
export async function LoadMeetingProviderForScheduling(
    selector: MeetingProviderSelector,
    contextUser: UserInfo
): Promise<MJMeetingProviderEntity | null> {
    const id = selector.MeetingProviderID?.trim() ?? '';
    const code = selector.MeetingProviderCode?.trim() ?? '';
    if (!id && !code) {
        throw new MeetingProviderOperationError(
            'INVALID_INPUT',
            'Provide either MeetingProviderID or MeetingProviderCode.'
        );
    }

    const filter = id
        ? `ID = '${EscapeSQLString(id)}' AND IsActive = 1`
        : `Code = '${EscapeSQLString(code)}' AND IsActive = 1`;

    const rv = new RunView();
    const result = await rv.RunView<MJMeetingProviderEntity>(
        {
            EntityName: MEETING_PROVIDER_ENTITY_NAME,
            ExtraFilter: filter,
            MaxRows: 1,
            ResultType: 'entity_object',
        },
        contextUser
    );

    if (!result.Success) {
        throw new MeetingProviderOperationError(
            'PROVIDER_ERROR',
            `Failed to load MJ: Meeting Providers row: ${result.ErrorMessage ?? 'unknown error'}`
        );
    }

    return result.Results[0] ?? null;
}

async function resolveProviderAndDriver(
    selector: MeetingProviderSelector,
    contextUser: UserInfo
): Promise<{ provider: MJMeetingProviderEntity; driver: BaseMeetingProvider }> {
    const provider = await LoadMeetingProviderForScheduling(selector, contextUser);
    if (!provider) {
        throw new MeetingProviderOperationError(
            'UNSUPPORTED_PROVIDER',
            'No active MJ: Meeting Providers row matched the supplied provider identifier.'
        );
    }

    const driverClass = provider.MeetingDriverClass?.trim() ?? '';
    if (!driverClass) {
        throw new MeetingProviderOperationError(
            'UNSUPPORTED_PROVIDER',
            `Meeting provider '${provider.Name}' does not configure a MeetingDriverClass for standalone platform meeting creation.`
        );
    }

    const driver = ResolveMeetingProviderDriver(driverClass);
    if (!driver) {
        throw new MeetingProviderOperationError(
            'UNSUPPORTED_PROVIDER',
            `Meeting provider driver '${driverClass}' is not registered in ClassFactory.`
        );
    }

    return { provider, driver };
}

/**
 * Direct server entrypoint for creating a platform meeting on a registered `MJ: Meeting Providers`
 * platform without any dependency on `bizapps-tasks`.
 */
export async function CreatePlatformMeeting(
    selector: MeetingProviderSelector,
    input: PlatformMeetingInput,
    contextUser: UserInfo,
    options?: PlatformMeetingOperationOptions
): Promise<PlatformMeetingResult> {
    const { provider, driver } = await resolveProviderAndDriver(selector, contextUser);
    return driver.CreateMeeting(provider, input, contextUser, options);
}

/**
 * Direct server entrypoint for retrieving details of an existing platform meeting.
 */
export async function GetPlatformMeeting(
    selector: MeetingProviderSelector,
    providerMeetingId: string,
    contextUser: UserInfo,
    options?: PlatformMeetingOperationOptions
): Promise<PlatformMeetingDetails | null> {
    const { provider, driver } = await resolveProviderAndDriver(selector, contextUser);
    return driver.GetMeeting(provider, providerMeetingId, contextUser, options);
}

/**
 * Direct server entrypoint for updating an existing platform meeting.
 */
export async function UpdatePlatformMeeting(
    selector: MeetingProviderSelector,
    providerMeetingId: string,
    input: PlatformMeetingInput,
    contextUser: UserInfo,
    options?: PlatformMeetingOperationOptions
): Promise<void> {
    const { provider, driver } = await resolveProviderAndDriver(selector, contextUser);
    return driver.UpdateMeeting(provider, providerMeetingId, input, contextUser, options);
}

/**
 * Direct server entrypoint for cancelling/deleting an existing platform meeting.
 */
export async function DeletePlatformMeeting(
    selector: MeetingProviderSelector,
    providerMeetingId: string,
    contextUser: UserInfo,
    options?: PlatformMeetingOperationOptions
): Promise<void> {
    const { provider, driver } = await resolveProviderAndDriver(selector, contextUser);
    return driver.DeleteMeeting(provider, providerMeetingId, contextUser, options);
}
