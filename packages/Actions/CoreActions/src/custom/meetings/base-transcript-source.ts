import { createHash } from 'crypto';
import { LogError, Metadata, RunView, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import {
    MEETING_PROVIDER_ENTITY_NAME,
    MEETING_PROVIDER_IDS,
    MJMeetingProviderEntity,
    MJTranscriptEntity,
    MJTranscriptionRunEntity,
    MJTranscriptSegmentEntity,
    TRANSCRIPT_ENTITY_NAME,
    type MJTranscriptEntity_ITranscriptMetadata,
} from '@memberjunction/core-entities';
import { ClassifyJoinUrl, type JoinUrlPlatform } from '@memberjunction/ai-bridge-server';
import { UserCache } from '@memberjunction/generic-database-provider';
import { MJGlobal, UUIDsEqual } from '@memberjunction/global';
import {
    DefaultMeetingCredentialResolver,
    type IMeetingCredentialResolver,
    type ResolvedCredentialMode,
    type ResolvedMeetingCredential,
} from './meeting-provider-credentials';
import { type ParsedTranscript, type TranscriptFormat } from './transcript-parsing';

const TRANSCRIPTION_RUN_ENTITY_NAME = 'MJ: Transcription Runs' as const;
const TRANSCRIPT_SEGMENT_ENTITY_NAME = 'MJ: Transcript Segments' as const;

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

/**
 * Thrown fail-closed by {@link BaseTranscriptSource} when an organization-wide credential is
 * used and the requesting user cannot be verified as the meeting's host or an invited attendee
 * from the meeting platform's participant list.
 */
export class TranscriptAuthorizationError extends Error {
    public readonly Code = 'NOT_MEETING_PARTICIPANT' as const;

    constructor(message: string) {
        super(message);
        this.name = 'TranscriptAuthorizationError';
    }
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

/**
 * Persistence seam allowing {@link BaseTranscriptSource} to write normalized `MJ: Transcripts`,
 * `MJ: Transcription Runs`, and `MJ: Transcript Segments` idempotently (injectable for unit tests).
 */
export interface ITranscriptPersistenceStore {
    FindExistingByExternalKey(
        meetingProviderId: string,
        externalTranscriptKey: string,
        contextUser: UserInfo
    ): Promise<ExistingTranscriptLookupResult | null>;

    PersistTranscript(input: PersistTranscriptInput): Promise<PersistedTranscriptRecord>;
}

export interface ExistingTranscriptLookupResult {
    TranscriptID: string;
    TranscriptionRunID: string | null;
    OwnerUserID: string;
    CanCallerRead: boolean;
    SegmentCount: number;
    WordCount: number;
    DurationMs: number | null;
    Speakers: string[];
    PlainText: string;
}

export interface PersistTranscriptInput {
    Title: string;
    SourceKind: MJTranscriptEntity['SourceKind'];
    OwnerUserID: string;
    MeetingProviderID: string | null;
    ExternalTranscriptKey: string | null;
    HostEntityID: string | null;
    HostRecordID: string | null;
    LanguageCode: string | null;
    ProviderName: string;
    Parsed: ParsedTranscript;
    DurationMs: number | null;
    Metadata: MJTranscriptEntity_ITranscriptMetadata;
}

export interface PersistedTranscriptRecord {
    TranscriptID: string;
    TranscriptionRunID: string;
    SegmentCount: number;
    WordCount: number;
    DurationMs: number | null;
}

export interface TranscriptRetrievalOptions {
    Retry?: TranscriptRetrievalRetryOptions;
    CredentialResolver?: IMeetingCredentialResolver;
    PersistenceStore?: ITranscriptPersistenceStore;
    MetadataProvider?: IMetadataProvider;
}

export type PersistedTranscriptStatus =
    | 'Ready'
    | 'NotReady'
    | 'NotConfigured'
    | 'UnsupportedProvider';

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

function escapeSqlStringLiteral(value: string): string {
    return value.replace(/'/g, "''");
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

/**
 * Classifies a meeting join URL via `@memberjunction/ai-bridge-server`'s `ClassifyJoinUrl`
 * (reusing the realtime bridge join-link resolver with zero duplicated URL rules) and maps
 * it to the matching seeded `MJ: Meeting Providers.ID`.
 */
export function ResolveMeetingProviderIDFromJoinUrl(joinUrl: string | null | undefined): string | null {
    if (!joinUrl || !joinUrl.trim()) {
        return null;
    }
    const platform = ClassifyJoinUrl(joinUrl);
    return MapJoinUrlPlatformToMeetingProviderID(platform);
}

/**
 * Default {@link ITranscriptPersistenceStore} writing `MJ: Transcripts`, `MJ: Transcription Runs`,
 * and `MJ: Transcript Segments` under `System` authority while validating caller readability via
 * a caller-scoped `RunView` before ever returning another owner's existing transcript row.
 */
export class DefaultTranscriptPersistenceStore implements ITranscriptPersistenceStore {
    private readonly metadataProvider?: IMetadataProvider;

    constructor(metadataProvider?: IMetadataProvider) {
        this.metadataProvider = metadataProvider;
    }

    public async FindExistingByExternalKey(
        meetingProviderId: string,
        externalTranscriptKey: string,
        contextUser: UserInfo
    ): Promise<ExistingTranscriptLookupResult | null> {
        const systemUser = UserCache.Instance.GetSystemUser();
        if (!systemUser) {
            throw new Error('System user is unavailable in UserCache for transcript deduplication lookup.');
        }

        const rv = new RunView();
        const filter =
            `MeetingProviderID = '${escapeSqlStringLiteral(meetingProviderId)}' ` +
            `AND ExternalTranscriptKey = '${escapeSqlStringLiteral(externalTranscriptKey)}'`;
        const existingResult = await rv.RunView<MJTranscriptEntity>(
            {
                EntityName: TRANSCRIPT_ENTITY_NAME,
                ExtraFilter: filter,
                MaxRows: 1,
                ResultType: 'entity_object',
            },
            systemUser
        );

        if (!existingResult.Success || existingResult.Results.length === 0) {
            return null;
        }

        const existing = existingResult.Results[0];
        const isOwner = UUIDsEqual(existing.OwnerUserID, contextUser.ID);
        let canCallerRead = isOwner;

        if (!canCallerRead) {
            // Verify Native DB RLS / ResourcePermission access strictly as contextUser.
            const callerCheck = await rv.RunView<MJTranscriptEntity>(
                {
                    EntityName: TRANSCRIPT_ENTITY_NAME,
                    ExtraFilter: `ID = '${escapeSqlStringLiteral(existing.ID)}'`,
                    MaxRows: 1,
                    ResultType: 'entity_object',
                },
                contextUser
            );
            canCallerRead = callerCheck.Success && callerCheck.Results.length > 0;
        }

        if (!canCallerRead) {
            return {
                TranscriptID: existing.ID,
                TranscriptionRunID: existing.ActiveTranscriptionRunID ?? null,
                OwnerUserID: existing.OwnerUserID,
                CanCallerRead: false,
                SegmentCount: 0,
                WordCount: 0,
                DurationMs: null,
                Speakers: [],
                PlainText: '',
            };
        }

        // Load active run segments strictly for the authorized reader.
        const segFilter = existing.ActiveTranscriptionRunID
            ? `TranscriptID = '${escapeSqlStringLiteral(existing.ID)}' AND TranscriptionRunID = '${escapeSqlStringLiteral(existing.ActiveTranscriptionRunID)}'`
            : `TranscriptID = '${escapeSqlStringLiteral(existing.ID)}'`;
        const segResult = await rv.RunView<MJTranscriptSegmentEntity>(
            {
                EntityName: TRANSCRIPT_SEGMENT_ENTITY_NAME,
                ExtraFilter: segFilter,
                OrderBy: 'Sequence ASC',
                ResultType: 'entity_object',
            },
            systemUser
        );

        const segments = segResult.Success ? segResult.Results : [];
        const speakers: string[] = [];
        const seenSpeakers = new Set<string>();
        const lines: string[] = [];
        for (const seg of segments) {
            const label = seg.SpeakerLabel?.trim() || null;
            if (label) {
                const key = label.toLowerCase();
                if (!seenSpeakers.has(key)) {
                    seenSpeakers.add(key);
                    speakers.push(label);
                }
                lines.push(`${label}: ${seg.Text}`);
            } else {
                lines.push(seg.Text);
            }
        }

        return {
            TranscriptID: existing.ID,
            TranscriptionRunID: existing.ActiveTranscriptionRunID ?? null,
            OwnerUserID: existing.OwnerUserID,
            CanCallerRead: true,
            SegmentCount: existing.SegmentCount,
            WordCount: existing.WordCount,
            DurationMs: existing.DurationMs ?? null,
            Speakers: speakers,
            PlainText: lines.join('\n'),
        };
    }

    public async PersistTranscript(input: PersistTranscriptInput): Promise<PersistedTranscriptRecord> {
        const systemUser = UserCache.Instance.GetSystemUser();
        if (!systemUser) {
            throw new Error('System user is unavailable in UserCache for persisting transcript records.');
        }

        const md = this.metadataProvider ?? new Metadata();
        const transcript = await md.GetEntityObject<MJTranscriptEntity>(
            TRANSCRIPT_ENTITY_NAME,
            systemUser
        );
        transcript.NewRecord();
        transcript.Title = truncateTitle(input.Title, 'Meeting Transcript');
        transcript.SourceKind = input.SourceKind;
        transcript.OwnerUserID = input.OwnerUserID;
        // Always Private by default — sharing is always an explicit act by the owner.
        transcript.VisibilityScope = 'Private';
        transcript.MeetingProviderID = input.MeetingProviderID;
        transcript.ExternalTranscriptKey = input.ExternalTranscriptKey;
        if (input.HostEntityID && input.HostRecordID) {
            transcript.HostEntityID = input.HostEntityID;
            transcript.HostRecordID = input.HostRecordID;
        }
        transcript.LanguageCode = input.LanguageCode;
        transcript.Status = 'Processing';
        transcript.DurationMs = input.DurationMs;
        transcript.SegmentCount = 0;
        transcript.WordCount = 0;
        transcript.MetadataJSON = JSON.stringify(input.Metadata);

        const savedTranscript = await transcript.Save();
        if (!savedTranscript) {
            throw new Error(
                `Failed to create MJ: Transcripts record: ${transcript.LatestResult?.Message ?? 'Unknown error'}`
            );
        }

        const run = await md.GetEntityObject<MJTranscriptionRunEntity>(
            TRANSCRIPTION_RUN_ENTITY_NAME,
            systemUser
        );
        run.NewRecord();
        run.TranscriptID = transcript.ID;
        run.RunNumber = 1;
        run.RunKind = 'Import';
        run.ExecutionLocation = 'ExternalProvider';
        run.ProviderName = input.ProviderName;
        const diarizationMethod: MJTranscriptionRunEntity['DiarizationMethod'] =
            input.Parsed.Speakers.length > 0 ? 'ProviderLabels' : 'None';
        run.DiarizationMethod = diarizationMethod;
        run.Status = 'Running';
        run.StartedAt = new Date();
        run.SegmentCount = 0;

        const savedRun = await run.Save();
        if (!savedRun) {
            await this.markTranscriptFailed(transcript);
            throw new Error(
                `Failed to create MJ: Transcription Runs record: ${run.LatestResult?.Message ?? 'Unknown error'}`
            );
        }

        try {
            const segments = input.Parsed.Segments;
            for (let i = 0; i < segments.length; i++) {
                const seg = segments[i];
                const segEntity = await md.GetEntityObject<MJTranscriptSegmentEntity>(
                    TRANSCRIPT_SEGMENT_ENTITY_NAME,
                    systemUser
                );
                segEntity.NewRecord();
                segEntity.TranscriptID = transcript.ID;
                segEntity.TranscriptionRunID = run.ID;
                segEntity.Sequence = i;
                segEntity.StartMs = Math.max(0, Math.round(seg.StartMs));
                segEntity.EndMs = Math.max(segEntity.StartMs, Math.round(seg.EndMs));
                segEntity.AudioChannel = 'External';
                segEntity.SpeakerKey = seg.SpeakerKey;
                segEntity.SpeakerLabel = seg.Speaker;
                segEntity.Text = seg.Text;
                segEntity.IsFinal = true;

                const savedSeg = await segEntity.Save();
                if (!savedSeg) {
                    throw new Error(
                        `Failed to create MJ: Transcript Segments row #${i}: ${segEntity.LatestResult?.Message ?? 'Unknown error'}`
                    );
                }
            }

            run.Status = 'Completed';
            run.CompletedAt = new Date();
            run.SegmentCount = segments.length;
            const completedRun = await run.Save();
            if (!completedRun) {
                throw new Error(
                    `Failed to mark MJ: Transcription Runs completed: ${run.LatestResult?.Message ?? 'Unknown error'}`
                );
            }

            const finalDurationMs = input.DurationMs ?? input.Parsed.DurationMs;
            transcript.ActiveTranscriptionRunID = run.ID;
            transcript.SegmentCount = segments.length;
            transcript.WordCount = input.Parsed.WordCount;
            transcript.DurationMs = finalDurationMs;
            transcript.Status = 'Ready';
            const finalizedTranscript = await transcript.Save();
            if (!finalizedTranscript) {
                throw new Error(
                    `Failed to finalize MJ: Transcripts record: ${transcript.LatestResult?.Message ?? 'Unknown error'}`
                );
            }

            return {
                TranscriptID: transcript.ID,
                TranscriptionRunID: run.ID,
                SegmentCount: segments.length,
                WordCount: input.Parsed.WordCount,
                DurationMs: finalDurationMs,
            };
        } catch (error) {
            const msg = error instanceof Error ? error.message : String(error);
            run.Status = 'Failed';
            run.CompletedAt = new Date();
            run.ErrorMessage = msg.slice(0, 2000);
            await run.Save().catch((e) => LogError(`Failed to update TranscriptionRun error status: ${e}`));
            await this.markTranscriptFailed(transcript);
            throw error;
        }
    }

    private async markTranscriptFailed(transcript: MJTranscriptEntity): Promise<void> {
        try {
            transcript.Status = 'Failed';
            await transcript.Save();
        } catch (error) {
            LogError(`Failed to mark MJ: Transcripts '${transcript.ID}' as Failed: ${error}`);
        }
    }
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
     * Authoritative host/attendee participant lookup called ONLY by {@link BaseTranscriptSource}
     * when retrieving under an organization-wide credential (`Mode === 'OrgCredential'`).
     *
     * Implementations MUST return participants from the platform API itself (never blindly echoing
     * unverified caller-supplied attendee arrays). Returning an empty array fails closed.
     */
    protected abstract FetchMeetingParticipants(
        request: TranscriptMeetingRequest,
        credential: ResolvedMeetingCredential,
        contextUser: UserInfo
    ): Promise<readonly MeetingParticipantInfo[]>;

    /**
     * Checks whether a completed transcript is ready for the meeting.
     * Return `null` when the transcript is not yet generated so base-class retry applies.
     */
    protected abstract FindTranscript(
        request: TranscriptMeetingRequest,
        credential: ResolvedMeetingCredential | null,
        contextUser: UserInfo
    ): Promise<TranscriptSourceReference | null>;

    /**
     * Downloads and normalizes the transcript identified by `reference`.
     */
    protected abstract FetchTranscript(
        reference: TranscriptSourceReference,
        credential: ResolvedMeetingCredential | null,
        contextUser: UserInfo
    ): Promise<TranscriptFetchPayload>;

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

            credential = await credentialResolver.ResolveForProvider(provider, contextUser);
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

            // MANDATORY BASE-CLASS AUTHORIZATION GATE under organization-wide credentials.
            // Runs BEFORE FindTranscript, BEFORE FetchTranscript, and BEFORE any DB write.
            if (credential.Mode === 'OrgCredential') {
                await this.enforceOrgCredentialParticipantAuthorization(request, credential, contextUser);
            }
        } else {
            credentialMode = 'LocalFile';
        }

        // Capped exponential-backoff polling loop for transcript readiness
        const retryConfig = this.normalizeRetryOptions(options.Retry);
        let reference: TranscriptSourceReference | null = null;
        let attempts = 0;

        for (let attempt = 1; attempt <= retryConfig.MaxAttempts; attempt++) {
            attempts = attempt;
            reference = await this.FindTranscript(request, credential, contextUser);
            if (reference) {
                break;
            }
            if (attempt < retryConfig.MaxAttempts) {
                const rawDelay = retryConfig.InitialDelayMs * Math.pow(retryConfig.BackoffMultiplier, attempt - 1);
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
        const canonicalExternalKey =
            effectiveProviderId && reference.ExternalTranscriptKey?.trim()
                ? clampExternalKey(reference.ExternalTranscriptKey)
                : null;

        // Idempotent deduplication check BEFORE downloading full transcript payload
        let persistExternalKey = canonicalExternalKey;
        if (effectiveProviderId && canonicalExternalKey) {
            const existingCanonical = await persistenceStore.FindExistingByExternalKey(
                effectiveProviderId,
                canonicalExternalKey,
                contextUser
            );

            if (existingCanonical) {
                if (existingCanonical.CanCallerRead) {
                    return {
                        Status: 'Ready',
                        TranscriptID: existingCanonical.TranscriptID,
                        TranscriptionRunID: existingCanonical.TranscriptionRunID,
                        MeetingProviderID: effectiveProviderId,
                        ExternalTranscriptKey: canonicalExternalKey,
                        CredentialMode: credentialMode,
                        Deduplicated: true,
                        SegmentCount: existingCanonical.SegmentCount,
                        WordCount: existingCanonical.WordCount,
                        DurationMs: existingCanonical.DurationMs,
                        Speakers: existingCanonical.Speakers,
                        PlainText: existingCanonical.PlainText,
                        Attempts: attempts,
                        Message: `Returned existing transcript '${existingCanonical.TranscriptID}' (idempotent match).`,
                    };
                }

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
                    return {
                        Status: 'Ready',
                        TranscriptID: existingOwnerCopy.TranscriptID,
                        TranscriptionRunID: existingOwnerCopy.TranscriptionRunID,
                        MeetingProviderID: effectiveProviderId,
                        ExternalTranscriptKey: ownerScopedKey,
                        CredentialMode: credentialMode,
                        Deduplicated: true,
                        SegmentCount: existingOwnerCopy.SegmentCount,
                        WordCount: existingOwnerCopy.WordCount,
                        DurationMs: existingOwnerCopy.DurationMs,
                        Speakers: existingOwnerCopy.Speakers,
                        PlainText: existingOwnerCopy.PlainText,
                        Attempts: attempts,
                        Message: `Returned existing user-scoped transcript '${existingOwnerCopy.TranscriptID}' (idempotent match).`,
                    };
                }
                persistExternalKey = ownerScopedKey;
            }
        }

        // Download and normalize transcript
        const fetched = await this.FetchTranscript(reference, credential, contextUser);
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
            Title: truncateTitle(reference.Title ?? request.Title, `${this.ProviderDisplayName} Transcript`),
            SourceKind: this.TranscriptSourceKind,
            OwnerUserID: contextUser.ID,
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
     * Non-overridable fail-closed host/attendee check enforced by {@link BaseTranscriptSource}
     * whenever an organization-wide credential is used.
     */
    private async enforceOrgCredentialParticipantAuthorization(
        request: TranscriptMeetingRequest,
        credential: ResolvedMeetingCredential,
        contextUser: UserInfo
    ): Promise<void> {
        const callerEmail = normalizeEmail(contextUser.Email);
        if (!callerEmail) {
            throw new TranscriptAuthorizationError(
                'Cannot verify meeting attendance under organization-wide credentials because the requesting user has no verified email address.'
            );
        }

        const participants = await this.FetchMeetingParticipants(request, credential, contextUser);
        if (!participants || participants.length === 0) {
            throw new TranscriptAuthorizationError(
                `Access denied: unable to verify host or attendee membership on '${this.ProviderDisplayName}' using organization-wide credentials.`
            );
        }

        const isAuthorized = participants.some((participant) => {
            const participantEmail = normalizeEmail(participant.Email);
            return participantEmail !== null && participantEmail === callerEmail;
        });

        if (!isAuthorized) {
            throw new TranscriptAuthorizationError(
                `Access denied: user '${callerEmail}' is neither the host nor an invited attendee of this '${this.ProviderDisplayName}' meeting.`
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
    contextUser: UserInfo
): Promise<MJMeetingProviderEntity | null> {
    const resolvedId =
        request.MeetingProviderID?.trim() || ResolveMeetingProviderIDFromJoinUrl(request.JoinUrl);
    const resolvedCode = request.MeetingProviderCode?.trim() || null;

    if (!resolvedId && !resolvedCode) {
        return null;
    }

    const rv = new RunView();
    const filter = resolvedId
        ? `ID = '${escapeSqlStringLiteral(resolvedId)}' AND IsActive = 1`
        : `Code = '${escapeSqlStringLiteral(resolvedCode!)}' AND IsActive = 1`;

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
    const provider = await LoadActiveMeetingProvider(request, contextUser);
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

    const driverKey = request.DriverClassOverride?.trim() || provider.TranscriptDriverClass?.trim();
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
