import { createHash } from 'crypto';
import { LogError, RunView, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import {
    MEETING_PROVIDER_ENTITY_NAME,
    MEETING_PROVIDER_IDS,
    MJMeetingProviderEntity,
    MJTranscriptEntity,
    type MJTranscriptEntity_ITranscriptMetadata,
    ResolveRequiredScopesForMeetingProvider,
} from '@memberjunction/core-entities';
import { ClassifyJoinUrl, type JoinUrlPlatform } from '@memberjunction/ai-bridge-server';
import { EscapeSQLString, MJGlobal } from '@memberjunction/global';
import {
    DefaultMeetingCredentialResolver,
    type IMeetingCredentialResolver,
    type ResolvedCredentialMode,
    type ResolvedMeetingCredential,
} from './meeting-provider-credentials.js';
import { type ParsedTranscript, type TranscriptFormat } from './transcript-parsing.js';
import type {
    DownloadedRecordingContent,
    MeetingRecordingDescriptor,
} from './meeting-recording-types.js';
import {
    DefaultTranscriptPersistenceStore,
    TranscriptAuthorizationError,
    type ExistingTranscriptLookupResult,
    type ITranscriptPersistenceStore,
} from './transcript-persistence-store.js';

export { TranscriptAuthorizationError };

/** Default lookup retries when a cloud transcript is still processing right after meeting end. */
const DEFAULT_MAX_RETRY_ATTEMPTS = 3;
/** Hard upper bound on polling retries per single invocation so action calls stay bounded. */
const HARD_MAX_RETRY_ATTEMPTS = 5;
/** Initial exponential backoff delay (2s) before re-polling provider transcript readiness. */
const DEFAULT_INITIAL_DELAY_MS = 2000;
/** Default ceiling (30s) for any single backoff wait between transcript readiness polls. */
const DEFAULT_MAX_DELAY_MS = 30000;
/** Hard upper bound (60s) on backoff wait per attempt to prevent runaway action timeouts. */
const HARD_MAX_DELAY_MS = 60000;
/** Exponential backoff factor (2x) between consecutive not-ready transcript polls. */
const DEFAULT_BACKOFF_MULTIPLIER = 2;
/** Matches SQL column `Transcript.ExternalTranscriptKey nvarchar(500)`. */
const MAX_EXTERNAL_KEY_LENGTH = 500;
/** Matches SQL column `Transcript.Title nvarchar(255)`. */
const MAX_TITLE_LENGTH = 255;
/** Upper bound on upstream error body text captured in server-side diagnostic logs (never returned to callers). */
const MAX_SERVER_LOG_ERROR_CHARS = 500;

/**
 * Authoritative platform meeting instance pinned once per retrieval so organization-wide
 * host/attendee authorization (`FetchMeetingParticipants`) and transcript discovery/download
 * (`FindTranscript` / `FetchTranscript`) are strictly bound to the exact same meeting occurrence
 * (preventing recurring-meeting or PMI occurrence mismatch).
 */
export interface PinnedMeetingInstance {
    /** Exact occurrence/instance identifier (Zoom recording UUID, Teams onlineMeeting ID, Google Meet conferenceRecord name). */
    InstanceID: string;
    /** Optional meeting title returned by the provider when resolving the instance. */
    Title?: string | null;
}

/**
 * Participant record returned by a meeting platform's authoritative participant/meeting API
 * for base-class host/attendee authorization under organization-wide credentials.
 */
export interface MeetingParticipantInfo {
    /** Authoritative email address / UPN returned by the platform API. */
    Email?: string | null;
    /** Optional human-readable display name (never used alone for authorization). */
    DisplayName?: string | null;
    /** Optional platform user identifier (e.g. Zoom user ID, Azure AD OID, Google user resource). */
    ExternalUserID?: string | null;
    /** Participant role when known. */
    Role?: 'Host' | 'CoHost' | 'Attendee';
}

/**
 * Request describing a meeting (or attached file) whose transcript should be retrieved and
 * normalized into MJ Core (`MJ: Transcripts`, `MJ: Transcription Runs`, `MJ: Transcript Segments`).
 */
export interface TranscriptMeetingRequest {
    /** Human-readable meeting title / calendar subject. */
    Title?: string | null;
    /** Meeting join URL (classified via `@memberjunction/ai-bridge-server` `ClassifyJoinUrl`). */
    JoinUrl?: string | null;
    /** Explicit `MJ: Meeting Providers.ID` when already known. */
    MeetingProviderID?: string | null;
    /** Explicit `MJ: Meeting Providers.Code` (e.g. `'Zoom'`, `'Teams'`, `'GoogleMeet'`). */
    MeetingProviderCode?: string | null;
    /** Optional explicit `MJ: Meeting Provider Accounts.ID` supplying org credentials and storage defaults. */
    MeetingProviderAccountID?: string | null;
    /** Platform-specific meeting identifier (Zoom numeric ID, Teams onlineMeeting ID, Google conferenceRecord name). */
    ExternalMeetingID?: string | null;
    /** Attached `MJ: Files.ID` when ingesting via `AttachedFileTranscriptSource`. */
    TranscriptFileID?: string | null;
    /** Optional inline raw transcript payload (VTT/SRT/JSON/text) for direct attached-file ingestion or tests. */
    InlineContent?: string | null;
    /** Optional format hint for inline or attached content. */
    InlineFormat?: TranscriptFormat;
    /** Optional organizer email hint (required by Microsoft Graph app-only lookup `/users/{organizer}/onlineMeetings`). */
    OrganizerEmail?: string | null;
    /** Optional scheduled meeting start time. */
    StartsAt?: Date | string | null;
    /** Optional scheduled meeting end time. */
    EndsAt?: Date | string | null;
    /** Optional polymorphic host entity ID (`MJ: Transcripts.HostEntityID`, must be paired with `HostRecordID`). */
    HostEntityID?: string | null;
    /** Optional polymorphic host record ID (`MJ: Transcripts.HostRecordID`, must be paired with `HostEntityID`). */
    HostRecordID?: string | null;
    /** Optional BCP-47 language code hint (e.g. `'en-US'`). */
    LanguageCode?: string | null;
    /** Optional explicit `BaseTranscriptSource` `ClassFactory` driver key override. */
    DriverClassOverride?: string | null;
}

/**
 * Provider reference to a discovered transcript returned by {@link BaseTranscriptSource.FindTranscript}.
 */
export interface TranscriptSourceReference {
    SourceKey: string;
    MeetingProviderID: string | null;
    ExternalTranscriptKey: string;
    ExternalMeetingID?: string | null;
    Title?: string | null;
    Format?: TranscriptFormat;
    LanguageCode?: string | null;
    DurationMs?: number | null;
    RecordedAtISO?: string | null;
    ProviderMetadata?: Record<string, string | number | boolean | null>;
}

/**
 * Fetched and normalized transcript payload returned by {@link BaseTranscriptSource.FetchTranscript}.
 */
export interface TranscriptFetchPayload {
    Reference: TranscriptSourceReference;
    Parsed: ParsedTranscript;
    RawContent?: string | null;
    ContentType?: string;
    LanguageCode?: string | null;
    DurationMs?: number | null;
}

/**
 * Bounded exponential-backoff retry configuration for transcripts that are still processing
 * on the meeting platform.
 */
export interface TranscriptRetrievalRetryOptions {
    /** Maximum lookup attempts (default 3, hard-capped at 5). */
    MaxAttempts?: number;
    /** Delay before the second attempt in milliseconds (default 2000). */
    InitialDelayMs?: number;
    /** Cap on any single backoff sleep in milliseconds (default 30000, hard-capped at 60000). */
    MaxDelayMs?: number;
    /** Exponential backoff multiplier (default 2). */
    BackoffMultiplier?: number;
    /** Injectable sleeper function for deterministic unit tests. */
    Sleep?: (ms: number) => Promise<void>;
}

export interface TranscriptRetrievalOptions {
    Retry?: TranscriptRetrievalRetryOptions;
    CredentialResolver?: IMeetingCredentialResolver;
    PersistenceStore?: ITranscriptPersistenceStore;
    MetadataProvider?: IMetadataProvider;
    AgentId?: string | null;
    ApplicationId?: string | null;
    RequiredScopes?: readonly string[];
    RequireExplicitBinding?: boolean;
    /** Optional explicit `MJ: Meeting Provider Accounts.ID` overriding `request.MeetingProviderAccountID`. */
    MeetingProviderAccountID?: string | null;
}

export type PersistedTranscriptStatus =
    | 'Ready'
    | 'NotReady'
    | 'NotConfigured'
    | 'UnsupportedProvider';

/** Status returned by {@link BaseTranscriptSource.ResolveAuthorizedRecordingSession}. */
export type AuthorizedRecordingSessionStatus =
    | 'Authorized'
    | 'NotReady'
    | 'NotConfigured'
    | 'UnsupportedProvider';

/**
 * Authorized meeting session pinned to an exact meeting occurrence after passing credential
 * resolution and (under org-wide credentials) mandatory base-class host/attendee verification.
 */
export interface AuthorizedRecordingSession {
    Status: AuthorizedRecordingSessionStatus;
    Credential: ResolvedMeetingCredential | null;
    CredentialMode: ResolvedCredentialMode | 'LocalFile' | null;
    PinnedInstance: PinnedMeetingInstance | null;
    MeetingProviderID: string | null;
    Attempts: number;
    Message: string;
}

export interface PersistedTranscriptResult {
    Status: PersistedTranscriptStatus;
    TranscriptID: string | null;
    TranscriptionRunID: string | null;
    MeetingProviderID: string | null;
    ExternalTranscriptKey: string | null;
    CredentialMode: ResolvedCredentialMode | 'LocalFile' | null;
    Deduplicated: boolean;
    SegmentCount: number;
    WordCount: number;
    DurationMs: number | null;
    Speakers: string[];
    PlainText: string | null;
    Attempts: number;
    Message: string;
}

function normalizeEmail(value: string | null | undefined): string | null {
    const trimmed = value?.trim().toLowerCase() ?? '';
    return trimmed.length > 0 && trimmed.includes('@') ? trimmed : null;
}

function truncateTitle(value: string | null | undefined, fallback: string): string {
    const cleaned = (value ?? '').trim() || fallback;
    return cleaned.length > MAX_TITLE_LENGTH ? cleaned.slice(0, MAX_TITLE_LENGTH) : cleaned;
}

function buildOwnerScopedExternalKey(canonicalKey: string, ownerUserId: string): string {
    const suffix = `#owner:${ownerUserId.trim().toLowerCase()}`;
    const combined = `${canonicalKey}${suffix}`;
    if (combined.length <= MAX_EXTERNAL_KEY_LENGTH) {
        return combined;
    }
    const digest = createHash('sha256').update(canonicalKey).digest('hex');
    const prefixMax = Math.max(0, MAX_EXTERNAL_KEY_LENGTH - suffix.length - digest.length - 1);
    return `${canonicalKey.slice(0, prefixMax)}:${digest}${suffix}`;
}

function clampExternalKey(rawKey: string): string {
    const trimmed = rawKey.trim();
    if (trimmed.length <= MAX_EXTERNAL_KEY_LENGTH) {
        return trimmed;
    }
    const digest = createHash('sha256').update(trimmed).digest('hex');
    const prefixMax = MAX_EXTERNAL_KEY_LENGTH - digest.length - 1;
    return `${trimmed.slice(0, prefixMax)}:${digest}`;
}

function defaultSleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
        setTimeout(resolve, ms);
    });
}

/**
 * Maps a {@link JoinUrlPlatform} (from `@memberjunction/ai-bridge-server`'s `ClassifyJoinUrl`)
 * to the seeded `MJ: Meeting Providers.ID`.
 */
export function MapJoinUrlPlatformToMeetingProviderID(
    platform: JoinUrlPlatform | null
): string | null {
    switch (platform) {
        case 'Zoom':
            return MEETING_PROVIDER_IDS.ZOOM;
        case 'Microsoft Teams':
            return MEETING_PROVIDER_IDS.MICROSOFT_TEAMS;
        case 'Google Meet':
            return MEETING_PROVIDER_IDS.GOOGLE_MEET;
        default:
            return null;
    }
}

/** Pattern matching MJ Meet join paths (`/meet/<JoinCode>`). */
const MJ_MEET_JOIN_URL_PATTERN = /(?:^|\/)meet\/([A-Za-z0-9]{6,16})(?:[/?#]|$)/i;

/**
 * Classifies a meeting join URL via `@memberjunction/ai-bridge-server`'s `ClassifyJoinUrl`
 * (reusing the realtime bridge join-link resolver with zero duplicated URL rules) and maps
 * it to the matching seeded `MJ: Meeting Providers.ID`. Also recognizes native `/meet/<JoinCode>`
 * MJ Meet URLs.
 */
export function ResolveMeetingProviderIDFromJoinUrl(joinUrl: string | null | undefined): string | null {
    if (!joinUrl || !joinUrl.trim()) {
        return null;
    }
    const platform = ClassifyJoinUrl(joinUrl);
    const mapped = MapJoinUrlPlatformToMeetingProviderID(platform);
    if (mapped) {
        return mapped;
    }
    if (MJ_MEET_JOIN_URL_PATTERN.test(joinUrl.trim())) {
        return MEETING_PROVIDER_IDS.MJ_MEET;
    }
    return null;
}

/**
 * Shared abstract base class for meeting transcript retrieval drivers (`@RegisterClass(BaseTranscriptSource, '<DriverKey>')`).
 *
 * Owns ALL cross-cutting orchestration and security guarantees so subclasses supply ONLY
 * platform-specific API calls:
 * 1. **Credential resolution** — per-user OAuth (`MJ: User Connected Accounts` + encrypted token vault)
 *    preferred first; administrator-configured `MeetingProvider.OrgCredentialID` fallback second.
 * 2. **Mandatory base-class host/attendee authorization under org credentials** — when running under
 *    `OrgCredential`, verifies that `contextUser` appears in the authoritative participant list returned
 *    by `FetchMeetingParticipants` BEFORE calling `FindTranscript`, `FetchTranscript`, or writing any
 *    `MJ: Transcripts` row. Subclasses cannot bypass this gate.
 * 3. **Capped exponential-backoff retry** — polls bounded attempts when a meeting transcript is still
 *    processing on the provider.
 * 4. **Idempotent persistence** — deduplicates on `(MeetingProviderID, ExternalTranscriptKey)` without
 *    ever leaking another user's private transcript row, and persists normalized `MJ: Transcripts`,
 *    `MJ: Transcription Runs`, and `MJ: Transcript Segments` as `Private` by default.
 */
export abstract class BaseTranscriptSource {
    /** Stable driver registration key (e.g. `'ZoomTranscriptSource'`). */
    public abstract get SourceKey(): string;

    /** Human-readable provider display name written to `MJ: Transcription Runs.ProviderName`. */
    public abstract get ProviderDisplayName(): string;

    /** Whether this source requires a `MJ: Meeting Providers` credential (false for `AttachedFileTranscriptSource`). */
    public get RequiresProviderCredentials(): boolean {
        return true;
    }

    /** `SourceKind` written to `MJ: Transcripts.SourceKind`. */
    public get TranscriptSourceKind(): MJTranscriptEntity['SourceKind'] {
        return 'ExternalImport';
    }

    /**
     * Resolves and pins the exact meeting occurrence/instance ONCE before org-credential
     * authorization and transcript retrieval so recurring meetings or PMIs can never authorize
     * against one occurrence while downloading another.
     *
     * Return `null` when the target meeting instance/recording does not exist yet (triggers
     * bounded retry). Concrete platform drivers (`ZoomTranscriptSource`, `TeamsTranscriptSource`,
     * `GoogleMeetTranscriptSource`) override this method to pin their occurrence identifier.
     */
    // case-violation-ok-legacy-back-compat: Published protected extension point — renaming breaks external subclasses
    protected async ResolveMeetingInstance(
        request: TranscriptMeetingRequest,
        _credential: ResolvedMeetingCredential | null,
        _contextUser: UserInfo
    ): Promise<PinnedMeetingInstance | null> {
        return {
            InstanceID: request.ExternalMeetingID?.trim() || request.JoinUrl?.trim() || 'default',
            Title: request.Title ?? null,
        };
    }

    /**
     * Authoritative host/attendee participant lookup called ONLY by {@link BaseTranscriptSource}
     * when retrieving under an organization-wide credential (`Mode === 'OrgCredential'`).
     *
     * Implementations MUST query the platform API for the exact `pinnedInstance` (never blindly
     * echoing unverified caller-supplied attendee arrays or querying an ambiguous recurring ID).
     * Returning an empty array fails closed.
     */
    // case-violation-ok-legacy-back-compat: Published protected extension point — renaming breaks external subclasses
    protected abstract FetchMeetingParticipants(
        request: TranscriptMeetingRequest,
        credential: ResolvedMeetingCredential,
        contextUser: UserInfo,
        pinnedInstance: PinnedMeetingInstance | null
    ): Promise<readonly MeetingParticipantInfo[]>;

    /**
     * Checks whether a completed transcript is ready for the pinned meeting instance.
     * Return `null` when the transcript is not yet generated so base-class retry applies.
     */
    // case-violation-ok-legacy-back-compat: Published protected extension point — renaming breaks external subclasses
    protected abstract FindTranscript(
        request: TranscriptMeetingRequest,
        credential: ResolvedMeetingCredential | null,
        contextUser: UserInfo,
        pinnedInstance: PinnedMeetingInstance | null,
        metadataProvider?: IMetadataProvider
    ): Promise<TranscriptSourceReference | null>;

    /**
     * Downloads and normalizes the transcript identified by `reference`.
     */
    // case-violation-ok-legacy-back-compat: Published protected extension point — renaming breaks external subclasses
    protected abstract FetchTranscript(
        reference: TranscriptSourceReference,
        credential: ResolvedMeetingCredential | null,
        contextUser: UserInfo,
        metadataProvider?: IMetadataProvider
    ): Promise<TranscriptFetchPayload>;

    /**
     * Lists downloadable cloud recording artifacts (audio, video, transcript) for the target meeting.
     * Defaults to an empty catalog so sources without cloud media recordings (such as
     * `AttachedFileTranscriptSource`) remain backward compatible.
     */
    public async FetchRecordingCatalog(
        _request: TranscriptMeetingRequest,
        _credential: ResolvedMeetingCredential | null,
        _contextUser: UserInfo,
        _pinnedInstance?: PinnedMeetingInstance | null
    ): Promise<MeetingRecordingDescriptor[]> {
        return [];
    }

    /**
     * Downloads raw binary bytes for a single recording descriptor returned by
     * {@link FetchRecordingCatalog}, enforcing strict provider host validation and byte caps.
     */
    public async DownloadRecordingContent(
        _descriptor: MeetingRecordingDescriptor,
        _credential: ResolvedMeetingCredential | null,
        _contextUser: UserInfo,
        _maxBytes?: number
    ): Promise<DownloadedRecordingContent> {
        throw new Error(`'${this.ProviderDisplayName}' does not support downloading meeting recordings.`);
    }

    /**
     * Runs the non-bypassable credential resolution, exact occurrence pinning (with bounded retry),
     * and mandatory org-credential host/attendee authorization gate for meeting recording sync.
     */
    public async ResolveAuthorizedRecordingSession(
        request: TranscriptMeetingRequest,
        provider: MJMeetingProviderEntity | null,
        contextUser: UserInfo,
        options: TranscriptRetrievalOptions = {}
    ): Promise<AuthorizedRecordingSession> {
        if (!contextUser || !contextUser.ID?.trim()) {
            throw new TranscriptAuthorizationError(
                'Authenticated contextUser is required to access meeting recordings.'
            );
        }

        if (!this.RequiresProviderCredentials) {
            return {
                Status: 'Authorized',
                Credential: null,
                CredentialMode: 'LocalFile',
                PinnedInstance: await this.ResolveMeetingInstance(request, null, contextUser),
                MeetingProviderID: provider?.ID ?? null,
                Attempts: 1,
                Message: `Authorized local source '${this.ProviderDisplayName}'.`,
            };
        }

        if (!provider) {
            return {
                Status: 'UnsupportedProvider',
                Credential: null,
                CredentialMode: null,
                PinnedInstance: null,
                MeetingProviderID: null,
                Attempts: 0,
                Message: `No active MJ: Meeting Providers record was provided for '${this.SourceKey}'.`,
            };
        }

        const credentialResolver = options.CredentialResolver ?? new DefaultMeetingCredentialResolver();
        const credential = await credentialResolver.ResolveForProvider(provider, contextUser, {
            AgentId: options.AgentId,
            ApplicationId: options.ApplicationId,
            RequiredScopes:
                options.RequiredScopes ??
                ResolveRequiredScopesForMeetingProvider(
                    provider.ConnectedAccountProvider ?? provider.Code ?? provider.Name,
                    'GetTranscript'
                ),
            RequireExplicitBinding: options.RequireExplicitBinding,
            MeetingProviderAccountID: options.MeetingProviderAccountID ?? request.MeetingProviderAccountID,
            Provider: options.MetadataProvider,
        });

        if (!credential) {
            return {
                Status: 'NotConfigured',
                Credential: null,
                CredentialMode: null,
                PinnedInstance: null,
                MeetingProviderID: provider.ID,
                Attempts: 0,
                Message: `No per-user connected account or organization-wide credential is configured for meeting provider '${provider.Name}'.`,
            };
        }

        const retryConfig = this.normalizeRetryOptions(options.Retry);
        let pinnedInstance: PinnedMeetingInstance | null = null;
        let attempts = 0;

        for (let attempt = 1; attempt <= retryConfig.MaxAttempts; attempt++) {
            attempts = attempt;
            pinnedInstance = await this.ResolveMeetingInstance(request, credential, contextUser);
            if (pinnedInstance) {
                break;
            }
            if (attempt < retryConfig.MaxAttempts) {
                const rawDelay =
                    retryConfig.InitialDelayMs * Math.pow(retryConfig.BackoffMultiplier, attempt - 1);
                const delayMs = Math.min(retryConfig.MaxDelayMs, Math.max(0, Math.round(rawDelay)));
                if (delayMs > 0) {
                    await retryConfig.Sleep(delayMs);
                }
            }
        }

        if (!pinnedInstance) {
            return {
                Status: 'NotReady',
                Credential: credential,
                CredentialMode: credential.Mode,
                PinnedInstance: null,
                MeetingProviderID: provider.ID,
                Attempts: attempts,
                Message: `Meeting instance or recordings are not ready yet on '${this.ProviderDisplayName}' after ${attempts} attempt(s).`,
            };
        }

        if (credential.Mode === 'OrgCredential') {
            await this.enforceOrgCredentialParticipantAuthorization(
                request,
                credential,
                contextUser,
                pinnedInstance
            );
        }

        return {
            Status: 'Authorized',
            Credential: credential,
            CredentialMode: credential.Mode,
            PinnedInstance: pinnedInstance,
            MeetingProviderID: provider.ID,
            Attempts: attempts,
            Message: `Authorized meeting session on '${this.ProviderDisplayName}'.`,
        };
    }

    /**
     * Executes the complete, non-bypassable retrieval and persistence pipeline:
     * credential resolution -> org-credential attendee authorization -> capped retry lookup ->
     * idempotent deduplication -> download & normalization -> `MJ: Transcripts` persistence.
     */
    public async RetrieveAndPersist(
        request: TranscriptMeetingRequest,
        provider: MJMeetingProviderEntity | null,
        contextUser: UserInfo,
        options: TranscriptRetrievalOptions = {}
    ): Promise<PersistedTranscriptResult> {
        if (!contextUser || !contextUser.ID?.trim()) {
            throw new TranscriptAuthorizationError('Authenticated contextUser is required to retrieve transcripts.');
        }

        const credentialResolver = options.CredentialResolver ?? new DefaultMeetingCredentialResolver();
        const persistenceStore =
            options.PersistenceStore ?? new DefaultTranscriptPersistenceStore(options.MetadataProvider);

        let credential: ResolvedMeetingCredential | null = null;
        let credentialMode: ResolvedCredentialMode | 'LocalFile' | null = null;

        const retryConfig = this.normalizeRetryOptions(options.Retry);
        let pinnedInstance: PinnedMeetingInstance | null = null;
        let attempts = 0;

        if (this.RequiresProviderCredentials) {
            if (!provider) {
                return {
                    Status: 'UnsupportedProvider',
                    TranscriptID: null,
                    TranscriptionRunID: null,
                    MeetingProviderID: null,
                    ExternalTranscriptKey: null,
                    CredentialMode: null,
                    Deduplicated: false,
                    SegmentCount: 0,
                    WordCount: 0,
                    DurationMs: null,
                    Speakers: [],
                    PlainText: null,
                    Attempts: 0,
                    Message: `No active MJ: Meeting Providers record was provided for '${this.SourceKey}'.`,
                };
            }

            credential = await credentialResolver.ResolveForProvider(provider, contextUser, {
                AgentId: options.AgentId,
                ApplicationId: options.ApplicationId,
                RequiredScopes:
                    options.RequiredScopes ??
                    ResolveRequiredScopesForMeetingProvider(
                        provider.ConnectedAccountProvider ?? provider.Code ?? provider.Name,
                        'GetTranscript'
                    ),
                RequireExplicitBinding: options.RequireExplicitBinding,
                Provider: options.MetadataProvider,
            });
            if (!credential) {
                return {
                    Status: 'NotConfigured',
                    TranscriptID: null,
                    TranscriptionRunID: null,
                    MeetingProviderID: provider.ID,
                    ExternalTranscriptKey: null,
                    CredentialMode: null,
                    Deduplicated: false,
                    SegmentCount: 0,
                    WordCount: 0,
                    DurationMs: null,
                    Speakers: [],
                    PlainText: null,
                    Attempts: 0,
                    Message: `No per-user connected account or organization-wide credential is configured for meeting provider '${provider.Name}'.`,
                };
            }
            credentialMode = credential.Mode;

            // Pin the exact meeting occurrence ONCE (with bounded retry if recording/instance is not ready yet)
            for (let attempt = 1; attempt <= retryConfig.MaxAttempts; attempt++) {
                attempts = attempt;
                pinnedInstance = await this.ResolveMeetingInstance(request, credential, contextUser);
                if (pinnedInstance) {
                    break;
                }
                if (attempt < retryConfig.MaxAttempts) {
                    const rawDelay =
                        retryConfig.InitialDelayMs * Math.pow(retryConfig.BackoffMultiplier, attempt - 1);
                    const delayMs = Math.min(retryConfig.MaxDelayMs, Math.max(0, Math.round(rawDelay)));
                    if (delayMs > 0) {
                        await retryConfig.Sleep(delayMs);
                    }
                }
            }

            if (!pinnedInstance) {
                return {
                    Status: 'NotReady',
                    TranscriptID: null,
                    TranscriptionRunID: null,
                    MeetingProviderID: provider.ID,
                    ExternalTranscriptKey: null,
                    CredentialMode: credentialMode,
                    Deduplicated: false,
                    SegmentCount: 0,
                    WordCount: 0,
                    DurationMs: null,
                    Speakers: [],
                    PlainText: null,
                    Attempts: attempts,
                    Message: `Meeting instance or transcript is not ready yet on '${this.ProviderDisplayName}' after ${attempts} attempt(s).`,
                };
            }

            // MANDATORY BASE-CLASS AUTHORIZATION GATE under organization-wide credentials,
            // strictly bound to `pinnedInstance`. Runs BEFORE FindTranscript, BEFORE DB dedup,
            // BEFORE FetchTranscript, and BEFORE any DB write.
            if (credential.Mode === 'OrgCredential') {
                await this.enforceOrgCredentialParticipantAuthorization(
                    request,
                    credential,
                    contextUser,
                    pinnedInstance
                );
            }
        } else {
            credentialMode = 'LocalFile';
        }

        // Capped exponential-backoff polling loop for transcript readiness on the pinned instance
        let reference: TranscriptSourceReference | null = null;
        const remainingAttempts = Math.max(1, retryConfig.MaxAttempts - Math.max(0, attempts - 1));
        for (let pollAttempt = 1; pollAttempt <= remainingAttempts; pollAttempt++) {
            attempts = this.RequiresProviderCredentials ? Math.max(attempts, pollAttempt) : pollAttempt;
            reference = await this.FindTranscript(
                request,
                credential,
                contextUser,
                pinnedInstance,
                options.MetadataProvider
            );
            if (reference) {
                break;
            }
            if (pollAttempt < remainingAttempts) {
                const rawDelay =
                    retryConfig.InitialDelayMs * Math.pow(retryConfig.BackoffMultiplier, pollAttempt - 1);
                const delayMs = Math.min(retryConfig.MaxDelayMs, Math.max(0, Math.round(rawDelay)));
                if (delayMs > 0) {
                    await retryConfig.Sleep(delayMs);
                }
            }
        }

        if (!reference) {
            return {
                Status: 'NotReady',
                TranscriptID: null,
                TranscriptionRunID: null,
                MeetingProviderID: provider?.ID ?? null,
                ExternalTranscriptKey: null,
                CredentialMode: credentialMode,
                Deduplicated: false,
                SegmentCount: 0,
                WordCount: 0,
                DurationMs: null,
                Speakers: [],
                PlainText: null,
                Attempts: attempts,
                Message: `Transcript is not ready yet on '${this.ProviderDisplayName}' after ${attempts} attempt(s).`,
            };
        }

        const effectiveProviderId = reference.MeetingProviderID ?? provider?.ID ?? null;
        const canonicalExternalKey = reference.ExternalTranscriptKey?.trim()
            ? clampExternalKey(reference.ExternalTranscriptKey)
            : null;

        // F25/F26: Verify caller Read authorization on any supplied (HostEntityID, HostRecordID)
        // BEFORE deduplication short-circuiting so unauthorized host links are always refused.
        const requestedHostEntityId = request.HostEntityID?.trim() || null;
        const requestedHostRecordId = request.HostRecordID?.trim() || null;
        if ((requestedHostEntityId || requestedHostRecordId) && persistenceStore.VerifyHostRecordReadAccess) {
            await persistenceStore.VerifyHostRecordReadAccess(
                requestedHostEntityId,
                requestedHostRecordId,
                contextUser
            );
        }

        // Idempotent deduplication check BEFORE downloading full transcript payload (works for both
        // external providers and attached files where MeetingProviderID is null — F26).
        // Strictly honors Transcript.Status so Failed / in-flight Processing rows are NEVER returned as 'Ready'.
        let persistExternalKey = canonicalExternalKey;
        let existingFailedTranscriptId: string | null = null;

        if (canonicalExternalKey) {
            const existingCanonical = await persistenceStore.FindExistingByExternalKey(
                effectiveProviderId,
                canonicalExternalKey,
                contextUser
            );

            if (existingCanonical) {
                if (existingCanonical.CanCallerRead) {
                    const handled = this.handleExistingReadableTranscript(
                        existingCanonical,
                        effectiveProviderId,
                        canonicalExternalKey,
                        credentialMode,
                        attempts
                    );
                    if (handled.ImmediateResult) {
                        return handled.ImmediateResult;
                    }
                    existingFailedTranscriptId = handled.ResumeFailedTranscriptID;
                } else {
                    // Another user holds a Private copy under the canonical key.
                    // Never leak that row or its existence; check/persist caller's own Private copy
                    // under a deterministic owner-scoped idempotency key.
                    const ownerScopedKey = buildOwnerScopedExternalKey(canonicalExternalKey, contextUser.ID);
                    const existingOwnerCopy = await persistenceStore.FindExistingByExternalKey(
                        effectiveProviderId,
                        ownerScopedKey,
                        contextUser
                    );
                    if (existingOwnerCopy && existingOwnerCopy.CanCallerRead) {
                        const handledOwner = this.handleExistingReadableTranscript(
                            existingOwnerCopy,
                            effectiveProviderId,
                            ownerScopedKey,
                            credentialMode,
                            attempts
                        );
                        if (handledOwner.ImmediateResult) {
                            return handledOwner.ImmediateResult;
                        }
                        existingFailedTranscriptId = handledOwner.ResumeFailedTranscriptID;
                    }
                    persistExternalKey = ownerScopedKey;
                }
            }
        }

        // Download and normalize transcript
        const fetched = await this.FetchTranscript(
            reference,
            credential,
            contextUser,
            options.MetadataProvider
        );
        const durationMs = fetched.DurationMs ?? reference.DurationMs ?? fetched.Parsed.DurationMs;
        const metadata: MJTranscriptEntity_ITranscriptMetadata = {
            sourceProvider: this.ProviderDisplayName,
            externalRecordingId: reference.ExternalMeetingID ?? reference.ExternalTranscriptKey,
            providerMetadata: {
                ...(reference.ProviderMetadata ?? {}),
                sourceKey: this.SourceKey,
                credentialMode: credentialMode ?? 'LocalFile',
                ...(reference.RecordedAtISO ? { recordedAtISO: reference.RecordedAtISO } : {}),
            },
        };

        const persisted = await persistenceStore.PersistTranscript({
            ExistingFailedTranscriptID: existingFailedTranscriptId,
            Title: truncateTitle(reference.Title ?? request.Title, `${this.ProviderDisplayName} Transcript`),
            SourceKind: this.TranscriptSourceKind,
            OwnerUserID: contextUser.ID,
            ContextUser: contextUser,
            MeetingProviderID: effectiveProviderId,
            ExternalTranscriptKey: persistExternalKey,
            HostEntityID: request.HostEntityID?.trim() || null,
            HostRecordID: request.HostRecordID?.trim() || null,
            LanguageCode: fetched.LanguageCode ?? reference.LanguageCode ?? request.LanguageCode ?? null,
            ProviderName: this.ProviderDisplayName,
            Parsed: fetched.Parsed,
            DurationMs: durationMs,
            Metadata: metadata,
        });

        return {
            Status: 'Ready',
            TranscriptID: persisted.TranscriptID,
            TranscriptionRunID: persisted.TranscriptionRunID,
            MeetingProviderID: effectiveProviderId,
            ExternalTranscriptKey: persistExternalKey,
            CredentialMode: credentialMode,
            Deduplicated: false,
            SegmentCount: persisted.SegmentCount,
            WordCount: persisted.WordCount,
            DurationMs: persisted.DurationMs,
            Speakers: fetched.Parsed.Speakers,
            PlainText: fetched.Parsed.PlainText,
            Attempts: attempts,
            Message: `Retrieved and persisted ${persisted.SegmentCount} transcript segment(s) from '${this.ProviderDisplayName}'.`,
        };
    }

    /**
     * Evaluates a caller-readable existing transcript row strictly by `Status` and
     * `TranscriptionRunID`:
     * - `'Ready'` + active run -> idempotent hit
     * - `'Processing' | 'Pending' | 'Streaming'` -> return `'NotReady'` (never false `'Ready'`)
     * - `'Failed'` -> resume non-destructively into the same Transcript with `RunNumber + 1`
     */
    private handleExistingReadableTranscript(
        existing: ExistingTranscriptLookupResult,
        meetingProviderId: string | null,
        externalKey: string,
        credentialMode: ResolvedCredentialMode | 'LocalFile' | null,
        attempts: number
    ): { ImmediateResult: PersistedTranscriptResult | null; ResumeFailedTranscriptID: string | null } {
        if (existing.Status === 'Ready' && existing.TranscriptionRunID) {
            return {
                ImmediateResult: {
                    Status: 'Ready',
                    TranscriptID: existing.TranscriptID,
                    TranscriptionRunID: existing.TranscriptionRunID,
                    MeetingProviderID: meetingProviderId,
                    ExternalTranscriptKey: externalKey,
                    CredentialMode: credentialMode,
                    Deduplicated: true,
                    SegmentCount: existing.SegmentCount,
                    WordCount: existing.WordCount,
                    DurationMs: existing.DurationMs,
                    Speakers: existing.Speakers,
                    PlainText: existing.PlainText,
                    Attempts: attempts,
                    Message: `Returned existing transcript '${existing.TranscriptID}' (idempotent match).`,
                },
                ResumeFailedTranscriptID: null,
            };
        }

        if (existing.Status === 'Failed') {
            return {
                ImmediateResult: null,
                ResumeFailedTranscriptID: existing.TranscriptID,
            };
        }

        // Pending / Processing / Streaming (or Ready missing ActiveTranscriptionRunID) -> still in progress
        return {
            ImmediateResult: {
                Status: 'NotReady',
                TranscriptID: existing.TranscriptID,
                TranscriptionRunID: existing.TranscriptionRunID,
                MeetingProviderID: meetingProviderId,
                ExternalTranscriptKey: externalKey,
                CredentialMode: credentialMode,
                Deduplicated: false,
                SegmentCount: 0,
                WordCount: 0,
                DurationMs: null,
                Speakers: [],
                PlainText: null,
                Attempts: attempts,
                Message: `Transcript '${existing.TranscriptID}' is currently in status '${existing.Status}' and not yet ready.`,
            },
            ResumeFailedTranscriptID: null,
        };
    }

    /**
     * Shared org-credential field reader consolidated from platform subclasses (F26).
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
     * Shared ISO-8601 duration computation consolidated from platform subclasses (F26).
     */
    // case-violation-ok-legacy-back-compat: Published protected extension point — renaming breaks external subclasses
    protected ComputeIsoDurationMs(
        startIso: string | null | undefined,
        endIso: string | null | undefined
    ): number | null {
        if (!startIso || !endIso) {
            return null;
        }
        const delta = Date.parse(endIso) - Date.parse(startIso);
        return Number.isFinite(delta) && delta > 0 ? delta : null;
    }

    /**
     * Shared participant deduplication helper consolidated from platform subclasses (F26).
     * Deduplicates by normalized email and external user ID while preserving first-seen entries.
     */
    // case-violation-ok-legacy-back-compat: Published protected extension point — renaming breaks external subclasses
    protected DeduplicateParticipants(
        rawParticipants: readonly MeetingParticipantInfo[]
    ): MeetingParticipantInfo[] {
        const result: MeetingParticipantInfo[] = [];
        const seenEmails = new Set<string>();
        const seenExternalIds = new Set<string>();
        for (const info of rawParticipants) {
            const emailLower = info.Email?.trim().toLowerCase() ?? '';
            const externalLower = info.ExternalUserID?.trim().toLowerCase() ?? '';
            if (emailLower && seenEmails.has(emailLower)) {
                continue;
            }
            if (!emailLower && externalLower && seenExternalIds.has(externalLower)) {
                continue;
            }
            if (emailLower) {
                seenEmails.add(emailLower);
            }
            if (externalLower) {
                seenExternalIds.add(externalLower);
            }
            result.push(info);
        }
        return result;
    }

    /**
     * Logs sanitized upstream provider error details server-side and returns a caller-safe error
     * containing only the provider display name, action label, and HTTP status (F26).
     */
    // case-violation-ok-legacy-back-compat: Published protected extension point — renaming breaks external subclasses
    protected BuildSanitizedProviderError(
        actionLabel: string,
        status: number,
        rawDetail: string
    ): Error {
        const sanitizedLogDetail = rawDetail
            .replace(/Bearer\s+[A-Za-z0-9._~+/=-]+/gi, 'Bearer [REDACTED]')
            .slice(0, MAX_SERVER_LOG_ERROR_CHARS);
        LogError(
            `${this.ProviderDisplayName} ${actionLabel} failed (HTTP ${status}): ${sanitizedLogDetail}`
        );
        return new Error(`${this.ProviderDisplayName} ${actionLabel} failed (HTTP ${status}).`);
    }

    /**
     * Non-overridable fail-closed host/attendee check enforced by {@link BaseTranscriptSource}
     * whenever an organization-wide credential is used (F22).
     * Matches against server-verified, non-user-editable identities (`contextUser.Email` guarded by
     * `MJUserEntityServer` plus verified `MJ: User Connected Accounts` `ExternalEmail`/`ExternalAccountID`).
     */
    private async enforceOrgCredentialParticipantAuthorization(
        request: TranscriptMeetingRequest,
        credential: ResolvedMeetingCredential,
        contextUser: UserInfo,
        pinnedInstance: PinnedMeetingInstance | null
    ): Promise<void> {
        const verifiedEmails = new Set<string>();
        const callerEmail = normalizeEmail(contextUser.Email);
        if (callerEmail) {
            verifiedEmails.add(callerEmail);
        }
        for (const extEmail of credential.VerifiedExternalEmails ?? []) {
            const normalized = normalizeEmail(extEmail);
            if (normalized) {
                verifiedEmails.add(normalized);
            }
        }

        const verifiedExternalIds = new Set<string>();
        for (const extId of credential.VerifiedExternalAccountIDs ?? []) {
            const trimmed = extId?.trim().toLowerCase();
            if (trimmed) {
                verifiedExternalIds.add(trimmed);
            }
        }

        if (verifiedEmails.size === 0 && verifiedExternalIds.size === 0) {
            throw new TranscriptAuthorizationError(
                'Cannot verify meeting attendance under organization-wide credentials because the requesting user has no verified email address or connected account identity.'
            );
        }

        const participants = await this.FetchMeetingParticipants(
            request,
            credential,
            contextUser,
            pinnedInstance
        );
        if (!participants || participants.length === 0) {
            throw new TranscriptAuthorizationError(
                `Access denied: unable to verify host or attendee membership on '${this.ProviderDisplayName}' using organization-wide credentials.`
            );
        }

        const isAuthorized = participants.some((participant) => {
            const participantEmail = normalizeEmail(participant.Email);
            if (participantEmail !== null && verifiedEmails.has(participantEmail)) {
                return true;
            }
            const participantExternalId = participant.ExternalUserID?.trim().toLowerCase() ?? '';
            return participantExternalId.length > 0 && verifiedExternalIds.has(participantExternalId);
        });

        if (!isAuthorized) {
            throw new TranscriptAuthorizationError(
                `Access denied: user '${callerEmail ?? contextUser.ID}' is neither the host nor an invited attendee of this '${this.ProviderDisplayName}' meeting.`
            );
        }
    }

    private normalizeRetryOptions(
        retry?: TranscriptRetrievalRetryOptions
    ): Required<TranscriptRetrievalRetryOptions> {
        const requestedAttempts = retry?.MaxAttempts ?? DEFAULT_MAX_RETRY_ATTEMPTS;
        const maxAttempts = Math.min(
            HARD_MAX_RETRY_ATTEMPTS,
            Math.max(1, Math.floor(Number.isFinite(requestedAttempts) ? requestedAttempts : DEFAULT_MAX_RETRY_ATTEMPTS))
        );
        const initialDelayMs = Math.min(
            HARD_MAX_DELAY_MS,
            Math.max(0, Math.floor(retry?.InitialDelayMs ?? DEFAULT_INITIAL_DELAY_MS))
        );
        const maxDelayMs = Math.min(
            HARD_MAX_DELAY_MS,
            Math.max(initialDelayMs, Math.floor(retry?.MaxDelayMs ?? DEFAULT_MAX_DELAY_MS))
        );
        const backoffMultiplier =
            typeof retry?.BackoffMultiplier === 'number' &&
            Number.isFinite(retry.BackoffMultiplier) &&
            retry.BackoffMultiplier >= 1
                ? Math.min(4, retry.BackoffMultiplier)
                : DEFAULT_BACKOFF_MULTIPLIER;

        return {
            MaxAttempts: maxAttempts,
            InitialDelayMs: initialDelayMs,
            MaxDelayMs: maxDelayMs,
            BackoffMultiplier: backoffMultiplier,
            Sleep: retry?.Sleep ?? defaultSleep,
        };
    }
}

/**
 * Instantiates a registered {@link BaseTranscriptSource} driver via `MJGlobal.Instance.ClassFactory`.
 */
export function ResolveTranscriptSourceDriver(
    driverClass: string | null | undefined
): BaseTranscriptSource | null {
    const trimmed = driverClass?.trim();
    if (!trimmed) {
        return null;
    }
    try {
        const instance = MJGlobal.Instance.ClassFactory.CreateInstance<BaseTranscriptSource>(
            BaseTranscriptSource,
            trimmed
        );
        if (!instance) {
            LogError(`No BaseTranscriptSource driver is registered under '${trimmed}'.`);
            return null;
        }
        return instance;
    } catch (error) {
        LogError(
            `Failed to instantiate BaseTranscriptSource driver '${trimmed}': ${
                error instanceof Error ? error.message : String(error)
            }`
        );
        return null;
    }
}

/**
 * Loads an active `MJ: Meeting Providers` row by explicit ID, explicit Code, or by classifying
 * `JoinUrl` via `@memberjunction/ai-bridge-server`'s `ClassifyJoinUrl`.
 */
export async function LoadActiveMeetingProvider(
    request: Pick<TranscriptMeetingRequest, 'MeetingProviderID' | 'MeetingProviderCode' | 'JoinUrl'>,
    contextUser: UserInfo,
    metadataProvider?: IMetadataProvider
): Promise<MJMeetingProviderEntity | null> {
    const resolvedId =
        request.MeetingProviderID?.trim() || ResolveMeetingProviderIDFromJoinUrl(request.JoinUrl);
    const resolvedCode = request.MeetingProviderCode?.trim() || null;

    if (!resolvedId && !resolvedCode) {
        return null;
    }

    const rv = metadataProvider ? RunView.FromMetadataProvider(metadataProvider) : new RunView();
    const filter = resolvedId
        ? `ID = '${EscapeSQLString(resolvedId)}' AND IsActive = 1`
        : `Code = '${EscapeSQLString(resolvedCode!)}' AND IsActive = 1`;

    const result = await rv.RunView<MJMeetingProviderEntity>(
        {
            EntityName: MEETING_PROVIDER_ENTITY_NAME,
            ExtraFilter: filter,
            MaxRows: 1,
            ResultType: 'entity_object',
        },
        contextUser
    );

    if (!result.Success || result.Results.length === 0) {
        return null;
    }
    return result.Results[0];
}

/**
 * High-level service entrypoint used by both server code and the thin `Get Meeting Transcript`
 * Action. Resolves the meeting provider (or `AttachedFileTranscriptSource`), instantiates the
 * registered {@link BaseTranscriptSource} driver, and runs `RetrieveAndPersist`.
 */
export async function RetrieveMeetingTranscript(
    request: TranscriptMeetingRequest,
    contextUser: UserInfo,
    options: TranscriptRetrievalOptions = {}
): Promise<PersistedTranscriptResult> {
    if (!contextUser || !contextUser.ID?.trim()) {
        throw new TranscriptAuthorizationError('Authenticated contextUser is required to retrieve transcripts.');
    }

    // 1. Attached-file / inline transcript path when no external meeting provider is specified
    const wantsAttachedFile =
        request.DriverClassOverride?.trim() === 'AttachedFileTranscriptSource' ||
        (Boolean(request.TranscriptFileID?.trim() || request.InlineContent?.trim()) &&
            !request.JoinUrl?.trim() &&
            !request.MeetingProviderID?.trim() &&
            !request.MeetingProviderCode?.trim());

    if (wantsAttachedFile) {
        const driver = ResolveTranscriptSourceDriver('AttachedFileTranscriptSource');
        if (!driver) {
            return {
                Status: 'UnsupportedProvider',
                TranscriptID: null,
                TranscriptionRunID: null,
                MeetingProviderID: null,
                ExternalTranscriptKey: null,
                CredentialMode: null,
                Deduplicated: false,
                SegmentCount: 0,
                WordCount: 0,
                DurationMs: null,
                Speakers: [],
                PlainText: null,
                Attempts: 0,
                Message: "Transcript driver 'AttachedFileTranscriptSource' is not registered.",
            };
        }
        return driver.RetrieveAndPersist(request, null, contextUser, options);
    }

    // 2. External meeting platform path via MJ: Meeting Providers
    const provider = await LoadActiveMeetingProvider(request, contextUser, options.MetadataProvider);
    if (!provider) {
        return {
            Status: 'UnsupportedProvider',
            TranscriptID: null,
            TranscriptionRunID: null,
            MeetingProviderID: null,
            ExternalTranscriptKey: null,
            CredentialMode: null,
            Deduplicated: false,
            SegmentCount: 0,
            WordCount: 0,
            DurationMs: null,
            Speakers: [],
            PlainText: null,
            Attempts: 0,
            Message:
                'Could not resolve an active MJ: Meeting Providers record from JoinUrl, MeetingProviderCode, or MeetingProviderID.',
        };
    }

    const configuredDriverKey = provider.TranscriptDriverClass?.trim() || null;
    const requestedOverride = request.DriverClassOverride?.trim() || null;
    if (requestedOverride && configuredDriverKey && requestedOverride !== configuredDriverKey) {
        return {
            Status: 'UnsupportedProvider',
            TranscriptID: null,
            TranscriptionRunID: null,
            MeetingProviderID: provider.ID,
            ExternalTranscriptKey: null,
            CredentialMode: null,
            Deduplicated: false,
            SegmentCount: 0,
            WordCount: 0,
            DurationMs: null,
            Speakers: [],
            PlainText: null,
            Attempts: 0,
            Message: `DriverClassOverride '${requestedOverride}' does not match configured driver '${configuredDriverKey}' for provider '${provider.Name}'.`,
        };
    }

    const driverKey = configuredDriverKey;
    if (!driverKey) {
        return {
            Status: 'UnsupportedProvider',
            TranscriptID: null,
            TranscriptionRunID: null,
            MeetingProviderID: provider.ID,
            ExternalTranscriptKey: null,
            CredentialMode: null,
            Deduplicated: false,
            SegmentCount: 0,
            WordCount: 0,
            DurationMs: null,
            Speakers: [],
            PlainText: null,
            Attempts: 0,
            Message: `Meeting provider '${provider.Name}' does not have a TranscriptDriverClass configured.`,
        };
    }

    const driver = ResolveTranscriptSourceDriver(driverKey);
    if (!driver) {
        return {
            Status: 'UnsupportedProvider',
            TranscriptID: null,
            TranscriptionRunID: null,
            MeetingProviderID: provider.ID,
            ExternalTranscriptKey: null,
            CredentialMode: null,
            Deduplicated: false,
            SegmentCount: 0,
            WordCount: 0,
            DurationMs: null,
            Speakers: [],
            PlainText: null,
            Attempts: 0,
            Message: `Transcript driver '${driverKey}' for provider '${provider.Name}' is not registered.`,
        };
    }

    return driver.RetrieveAndPersist(request, provider, contextUser, options);
}

/** Per-meeting result entry emitted by {@link RunHostOwnedScheduledTranscriptFetch}. */
export interface HostScheduledTranscriptFetchItemResult {
    Request: TranscriptMeetingRequest;
    Outcome: PersistedTranscriptStatus | 'Unauthorized' | 'Error';
    Result: PersistedTranscriptResult | null;
    ErrorMessage?: string;
}

/** Aggregate summary returned by {@link RunHostOwnedScheduledTranscriptFetch}. */
export interface HostScheduledTranscriptFetchSummary {
    HostUserID: string;
    ProcessedCount: number;
    ReadyCount: number;
    NotReadyCount: number;
    FailedCount: number;
    Items: HostScheduledTranscriptFetchItemResult[];
}

/**
 * F22: Host-owned scheduled transcript retrieval sweep (library entry point ready for scheduled-job wiring).
 *
 * NOTE: This function is currently a reusable library entry point in `@memberjunction/core-actions`
 * with no built-in scheduled job driver invoking it yet; scheduling drivers or host applications can
 * invoke it per host user to poll pending meetings asynchronously.
 *
 * Executes each pending meeting transcript fetch strictly under the owning `hostUser`'s
 * authenticated identity (preferring `hostUser`'s per-user OAuth connection first, or org
 * credentials with mandatory base-class host/attendee verification second) so transcripts are
 * persisted privately under `hostUser.ID` and never fetched under a shared unauthenticated context.
 * Defaults to `MaxAttempts = 1` per scheduled tick so recurring sweeps do not sleep inside workers.
 */
export async function RunHostOwnedScheduledTranscriptFetch(
    requests: readonly TranscriptMeetingRequest[],
    hostUser: UserInfo,
    options: TranscriptRetrievalOptions = {}
): Promise<HostScheduledTranscriptFetchSummary> {
    if (!hostUser || !hostUser.ID?.trim()) {
        throw new TranscriptAuthorizationError(
            'Authenticated hostUser is required for host-owned scheduled transcript retrieval.'
        );
    }

    const effectiveOptions: TranscriptRetrievalOptions = {
        ...options,
        Retry: {
            MaxAttempts: 1,
            ...(options.Retry ?? {}),
        },
    };

    const items: HostScheduledTranscriptFetchItemResult[] = [];
    let readyCount = 0;
    let notReadyCount = 0;
    let failedCount = 0;

    for (const request of requests) {
        try {
            const result = await RetrieveMeetingTranscript(request, hostUser, effectiveOptions);
            if (result.Status === 'Ready') {
                readyCount += 1;
            } else if (result.Status === 'NotReady') {
                notReadyCount += 1;
            } else {
                failedCount += 1;
            }
            items.push({ Request: request, Outcome: result.Status, Result: result });
        } catch (error) {
            failedCount += 1;
            const outcome = error instanceof TranscriptAuthorizationError ? 'Unauthorized' : 'Error';
            items.push({
                Request: request,
                Outcome: outcome,
                Result: null,
                ErrorMessage: error instanceof Error ? error.message : String(error),
            });
        }
    }

    return {
        HostUserID: hostUser.ID,
        ProcessedCount: requests.length,
        ReadyCount: readyCount,
        NotReadyCount: notReadyCount,
        FailedCount: failedCount,
        Items: items,
    };
}
