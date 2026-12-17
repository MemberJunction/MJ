import { createPrivateKey, sign as cryptoSign } from 'crypto';
import type { UserInfo } from '@memberjunction/core';
import { ClassifyJoinUrl } from '@memberjunction/ai-bridge-server';
import { MEETING_PROVIDER_IDS } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import {
    BaseTranscriptSource,
    TranscriptAuthorizationError,
    type MeetingParticipantInfo,
    type PinnedMeetingInstance,
    type TranscriptFetchPayload,
    type TranscriptMeetingRequest,
    type TranscriptSourceReference,
} from '../../base/base-transcript-source.js';
import type { ResolvedMeetingCredential } from '../../base/meeting-provider-credentials.js';
import {
    DownloadBoundedRecording,
    GOOGLE_RECORDING_HOST_POLICY,
} from '../../base/meeting-recording-download.js';
import type {
    DownloadedRecordingContent,
    MeetingRecordingDescriptor,
    MeetingRecordingMediaKind,
} from '../../base/meeting-recording-types.js';
import {
    ParseGoogleMeetTranscriptEntries,
    type GoogleMeetTranscriptEntryInput,
} from '../../base/transcript-parsing.js';

const GOOGLE_MEET_API_BASE = 'https://meet.googleapis.com/v2';
const GOOGLE_DRIVE_API_BASE = 'https://www.googleapis.com/drive/v3';
const GOOGLE_CALENDAR_API_BASE = 'https://www.googleapis.com/calendar/v3';
const GOOGLE_OAUTH_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const GOOGLE_USERINFO_URL = 'https://www.googleapis.com/oauth2/v3/userinfo';
const GOOGLE_MEET_READONLY_SCOPE = 'https://www.googleapis.com/auth/meetings.space.readonly';
const GOOGLE_DRIVE_READONLY_SCOPE = 'https://www.googleapis.com/auth/drive.readonly';
const GOOGLE_CALENDAR_EVENTS_READONLY_SCOPE = 'https://www.googleapis.com/auth/calendar.events.readonly';
const GOOGLE_USERINFO_EMAIL_SCOPE = 'https://www.googleapis.com/auth/userinfo.email';
/** Per-request HTTP timeout (15s) for Google Meet & Calendar API calls. */
const GOOGLE_REQUEST_TIMEOUT_MS = 15000;
/** Safety buffer (60s) subtracted from Google DWD OAuth token TTL before cache expiry. */
const GOOGLE_TOKEN_SAFETY_MARGIN_MS = 60000;
/** Maximum window (2h) between a Google Calendar event start time and a conferenceRecord start time to count as the same occurrence; wide enough for early join / late start / overruns while narrow enough not to collide with adjacent days in a daily recurring series. */
const GOOGLE_CALENDAR_EVENT_MATCH_WINDOW_MS = 2 * 60 * 60 * 1000;
/** Upper bound on Google Meet participant pagination calls (25 * 100 = 2,500 participants). */
const GOOGLE_MAX_PARTICIPANT_PAGES = 25;
/** Upper bound on Google Meet transcript entry pagination calls (100 * 100 = 10,000 utterances); refuses truncation if exceeded. */
const GOOGLE_MAX_ENTRY_PAGES = 100;

interface GoogleOAuthTokenResponse {
    access_token?: string;
    expires_in?: number;
}

interface GoogleUserInfoResponse {
    sub?: string;
    email?: string;
    email_verified?: boolean;
}

interface GoogleConferenceRecord {
    name?: string;
    startTime?: string;
    endTime?: string;
    space?: string;
}

interface GoogleConferenceRecordsListResponse {
    conferenceRecords?: GoogleConferenceRecord[];
}

interface GoogleMeetSpaceResource {
    name?: string;
    meetingCode?: string;
}

interface GoogleCalendarEventItem {
    status?: string;
    hangoutLink?: string;
    start?: { dateTime?: string; date?: string };
    organizer?: { email?: string; displayName?: string };
    conferenceData?: {
        entryPoints?: Array<{ uri?: string; entryPointType?: string }>;
    };
    attendees?: Array<{
        email?: string;
        displayName?: string;
        resource?: boolean;
        responseStatus?: 'needsAction' | 'declined' | 'tentative' | 'accepted' | string;
    }>;
}

interface GoogleCalendarEventsListResponse {
    items?: GoogleCalendarEventItem[];
    nextPageToken?: string;
}

interface GoogleMeetParticipant {
    name?: string;
    signedinUser?: {
        user?: string;
        displayName?: string;
        email?: string;
    };
    anonymousUser?: {
        displayName?: string;
    };
    phoneUser?: {
        displayName?: string;
    };
}

interface GoogleMeetParticipantsListResponse {
    participants?: GoogleMeetParticipant[];
    nextPageToken?: string;
}

interface GoogleMeetTranscriptResource {
    name?: string;
    state?: 'STATE_UNSPECIFIED' | 'STARTED' | 'ENDED' | 'FILE_GENERATED';
    startTime?: string;
    endTime?: string;
}

interface GoogleMeetTranscriptsListResponse {
    transcripts?: GoogleMeetTranscriptResource[];
}

interface GoogleMeetEntriesListResponse {
    transcriptEntries?: GoogleMeetTranscriptEntryInput[];
    nextPageToken?: string;
}

interface GoogleMeetRecordingResource {
    name?: string;
    state?: 'STATE_UNSPECIFIED' | 'STARTED' | 'ENDED' | 'FILE_GENERATED';
    startTime?: string;
    endTime?: string;
    driveDestination?: {
        file?: string;
        exportUri?: string;
    };
}

interface GoogleMeetRecordingsListResponse {
    recordings?: GoogleMeetRecordingResource[];
    nextPageToken?: string;
}

interface GoogleDriveFileMetadata {
    id?: string;
    name?: string;
    mimeType?: string;
    size?: string | number;
}

interface GoogleCachedToken {
    accessToken: string;
    expiresAtMs: number;
}

interface CachedGoogleMeetTarget {
    conferenceRecordName: string;
    transcriptName: string;
}

const googleDwdTokenCache = new Map<string, GoogleCachedToken>();

/** Clears the in-process Google Workspace Domain-Wide Delegation token cache (useful in unit tests). */
export function ClearGoogleMeetTranscriptTokenCache(): void {
    googleDwdTokenCache.clear();
}

/**
 * Extracts a Google Meet meeting code (e.g. `abc-defg-hij`) from a `meet.google.com` join URL.
 */
export function ExtractGoogleMeetCodeFromUrl(joinUrl: string | null | undefined): string | null {
    if (!joinUrl || ClassifyJoinUrl(joinUrl) !== 'Google Meet') {
        return null;
    }
    try {
        const parsed = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(joinUrl.trim()) ? joinUrl.trim() : `https://${joinUrl.trim()}`);
        const segments = parsed.pathname.split('/').filter((s) => s.length > 0);
        const candidate = segments[0] ?? '';
        if (/^[a-z]{3}-[a-z]{4}-[a-z]{3}$/i.test(candidate)) {
            return candidate.toLowerCase();
        }
        return null;
    } catch {
        return null;
    }
}

function base64UrlEncode(input: string | Buffer): string {
    return Buffer.from(input).toString('base64url');
}

/**
 * Signs an RS256 Google Service Account JWT assertion for Domain-Wide Delegation using
 * Node's built-in `crypto.sign` with an explicit `KeyObject` (zero external dependencies).
 */
export function CreateGoogleServiceAccountJwt(params: {
    ServiceAccountEmail: string;
    PrivateKeyPem: string;
    SubjectEmail: string;
    Scope: string;
    NowEpochSeconds?: number;
}): string {
    const now = params.NowEpochSeconds ?? Math.floor(Date.now() / 1000);
    const header = base64UrlEncode(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
    const claims = base64UrlEncode(
        JSON.stringify({
            iss: params.ServiceAccountEmail,
            sub: params.SubjectEmail,
            scope: params.Scope,
            aud: GOOGLE_OAUTH_TOKEN_URL,
            iat: now,
            exp: now + 3600,
        })
    );
    const signingInput = `${header}.${claims}`;
    const normalizedPem = params.PrivateKeyPem.replace(/\\n/g, '\n');
    const privateKey = createPrivateKey(normalizedPem);
    const signature = cryptoSign('sha256', Buffer.from(signingInput, 'utf8'), privateKey).toString('base64url');
    return `${signingInput}.${signature}`;
}

function normalizeResourcePath(resourceName: string, expectedPrefix: string): string {
    const trimmed = resourceName.trim().replace(/^\/+/, '');
    if (!trimmed.startsWith(expectedPrefix) || trimmed.includes('..')) {
        throw new Error(`Invalid Google Meet resource name '${resourceName}'.`);
    }
    return trimmed;
}

function classifyGoogleDriveRecording(
    metadata: GoogleDriveFileMetadata | null
): { MediaKind: MeetingRecordingMediaKind; FileExtension: string; MimeType: string } {
    const mime = (metadata?.mimeType ?? '').trim().toLowerCase();
    const fileName = (metadata?.name ?? '').trim().toLowerCase();
    const extMatch = /\.([a-z0-9]{2,5})$/.exec(fileName);
    const nameExt = extMatch ? extMatch[1] : '';

    const isAudio =
        mime.startsWith('audio/') ||
        nameExt === 'm4a' ||
        nameExt === 'mp3' ||
        nameExt === 'wav' ||
        nameExt === 'aac' ||
        nameExt === 'ogg';

    if (isAudio) {
        if (mime === 'audio/mpeg' || nameExt === 'mp3') {
            return { MediaKind: 'audio', FileExtension: 'mp3', MimeType: 'audio/mpeg' };
        }
        if (mime === 'audio/wav' || mime === 'audio/x-wav' || nameExt === 'wav') {
            return { MediaKind: 'audio', FileExtension: 'wav', MimeType: 'audio/wav' };
        }
        if (mime === 'audio/webm' || nameExt === 'webm') {
            return { MediaKind: 'audio', FileExtension: 'webm', MimeType: 'audio/webm' };
        }
        return {
            MediaKind: 'audio',
            FileExtension: nameExt || 'm4a',
            MimeType: mime || 'audio/mp4',
        };
    }

    if (mime === 'video/webm' || nameExt === 'webm') {
        return { MediaKind: 'video', FileExtension: 'webm', MimeType: 'video/webm' };
    }
    if (mime === 'video/quicktime' || nameExt === 'mov') {
        return { MediaKind: 'video', FileExtension: 'mov', MimeType: 'video/quicktime' };
    }
    return {
        MediaKind: 'video',
        FileExtension: nameExt || 'mp4',
        MimeType: mime || 'video/mp4',
    };
}

/**
 * Google Meet transcript source (`BaseTranscriptSource`) backed by Google Meet REST API v2.
 *
 * Supports BOTH:
 * - **Per-user Google Workspace OAuth (`UserOAuth`)**: uses the calling user's Google OAuth Bearer token
 *   (`https://www.googleapis.com/auth/meetings.space.readonly`).
 * - **Organization-wide Google Workspace Domain-Wide Delegation (`OrgCredential`)**: signs an RS256
 *   service-account JWT assertion, resolves the conference record and participants, verifies caller
 *   participation via Google's verified `userinfo.sub` <-> `signedinUser.user` identity match in
 *   `FetchMeetingParticipants`, and reads paginated `/transcripts/{id}/entries` once
 *   `state === 'FILE_GENERATED'`.
 */
@RegisterClass(BaseTranscriptSource, 'GoogleMeetTranscriptSource')
export class GoogleMeetTranscriptSource extends BaseTranscriptSource {
    private readonly targetsByRef = new Map<string, CachedGoogleMeetTarget>();
    private readonly pinnedConferenceRecords = new Map<string, GoogleConferenceRecord>();

    public override get SourceKey(): string {
        return 'GoogleMeetTranscriptSource';
    }

    public override get ProviderDisplayName(): string {
        return 'Google Meet';
    }

    /** Maximum `/entries` pages fetched before failing closed to avoid persisting a truncated transcript. */
    // case-violation-ok-legacy-back-compat: Published protected extension point — renaming breaks external subclasses
    protected get MaxEntryPages(): number {
        return GOOGLE_MAX_ENTRY_PAGES;
    }

    protected override async ResolveMeetingInstance(
        request: TranscriptMeetingRequest,
        credential: ResolvedMeetingCredential | null,
        contextUser: UserInfo
    ): Promise<PinnedMeetingInstance | null> {
        if (!credential) {
            return null;
        }
        const accessToken = await this.getAccessToken(credential, contextUser);
        const conferenceRecord = await this.resolveConferenceRecord(request, accessToken);
        if (!conferenceRecord?.name) {
            return null;
        }
        const recordPath = normalizeResourcePath(conferenceRecord.name, 'conferenceRecords/');
        this.pinnedConferenceRecords.set(recordPath, conferenceRecord);
        return {
            InstanceID: recordPath,
            Title: request.Title ?? null,
        };
    }

    protected override async FetchMeetingParticipants(
        request: TranscriptMeetingRequest,
        credential: ResolvedMeetingCredential,
        contextUser: UserInfo,
        pinnedInstance: PinnedMeetingInstance | null
    ): Promise<readonly MeetingParticipantInfo[]> {
        if (!pinnedInstance?.InstanceID) {
            return [];
        }
        const recordPath = normalizeResourcePath(pinnedInstance.InstanceID, 'conferenceRecords/');
        const accessToken = await this.getAccessToken(credential, contextUser);
        const rawParticipants = await this.listParticipants(recordPath, accessToken);

        // Google Meet v2 participants expose `signedinUser.user = "users/<googleSub>"` rather than
        // raw email addresses. Under OrgCredential DWD, verify the calling user's own Google `sub`
        // via Google's userinfo endpoint using the server-derived subject (NEVER caller OrganizerEmail).
        let verifiedCallerSub: string | null = null;
        let verifiedCallerEmail: string | null = null;
        if (credential.Mode === 'OrgCredential') {
            const subjectEmail = this.resolveDelegatedSubjectEmail(credential, contextUser);
            const callerToken = await this.getDwdTokenForSubject(
                credential,
                subjectEmail,
                `${GOOGLE_MEET_READONLY_SCOPE} ${GOOGLE_USERINFO_EMAIL_SCOPE}`
            );
            const userInfoResp = await fetch(GOOGLE_USERINFO_URL, {
                method: 'GET',
                headers: {
                    Authorization: `Bearer ${callerToken}`,
                    Accept: 'application/json',
                },
                signal: AbortSignal.timeout(GOOGLE_REQUEST_TIMEOUT_MS),
            });
            if (userInfoResp.ok) {
                const info = (await userInfoResp.json()) as GoogleUserInfoResponse;
                if (info.sub && info.email) {
                    verifiedCallerSub = `users/${info.sub}`;
                    verifiedCallerEmail = info.email.trim();
                }
            }
        }

        const result: MeetingParticipantInfo[] = [];
        for (const p of rawParticipants) {
            const signedIn = p.signedinUser;
            const userResource = signedIn?.user?.trim() || null;
            let resolvedEmail = signedIn?.email?.trim() || null;
            if (!resolvedEmail && verifiedCallerSub && verifiedCallerEmail && userResource === verifiedCallerSub) {
                resolvedEmail = verifiedCallerEmail;
            }
            result.push({
                Email: resolvedEmail,
                DisplayName:
                    signedIn?.displayName ?? p.anonymousUser?.displayName ?? p.phoneUser?.displayName ?? null,
                ExternalUserID: userResource ?? p.name ?? null,
                Role: 'Attendee',
            });
        }

        // F22: Also inspect matching Google Calendar event invitees on verified joined participant
        // calendars so invited attendees who did not join pass without trusting caller-self-attested events.
        const conferenceRecord = this.pinnedConferenceRecords.get(recordPath) ?? null;
        const calendarInvited = await this.fetchCalendarInvitedParticipants(
            request,
            credential,
            contextUser,
            conferenceRecord,
            accessToken,
            result
        );
        result.push(...calendarInvited);

        return this.DeduplicateParticipants(result);
    }

    protected override async FindTranscript(
        request: TranscriptMeetingRequest,
        credential: ResolvedMeetingCredential | null,
        contextUser: UserInfo,
        pinnedInstance: PinnedMeetingInstance | null
    ): Promise<TranscriptSourceReference | null> {
        if (!credential || !pinnedInstance?.InstanceID) {
            return null;
        }

        const recordPath = normalizeResourcePath(pinnedInstance.InstanceID, 'conferenceRecords/');
        const conferenceRecord = this.pinnedConferenceRecords.get(recordPath);
        const accessToken = await this.getAccessToken(credential, contextUser);
        const url = `${GOOGLE_MEET_API_BASE}/${recordPath}/transcripts`;
        const response = await fetch(url, {
            method: 'GET',
            headers: {
                Authorization: `Bearer ${accessToken}`,
                Accept: 'application/json',
            },
            signal: AbortSignal.timeout(GOOGLE_REQUEST_TIMEOUT_MS),
        });

        if (response.status === 404) {
            return null;
        }
        if (!response.ok) {
            const detail = await response.text();
            throw this.BuildSanitizedProviderError('transcripts lookup', response.status, detail);
        }

        const data = (await response.json()) as GoogleMeetTranscriptsListResponse;
        const readyTranscript = (data.transcripts ?? []).find(
            (t) => Boolean(t.name) && t.state === 'FILE_GENERATED'
        );

        if (!readyTranscript?.name) {
            return null;
        }

        const transcriptPath = normalizeResourcePath(readyTranscript.name, 'conferenceRecords/');
        const externalKey = `googlemeet:${transcriptPath}`;
        this.targetsByRef.set(externalKey, {
            conferenceRecordName: recordPath,
            transcriptName: transcriptPath,
        });

        const startIso = readyTranscript.startTime ?? conferenceRecord?.startTime;
        const endIso = readyTranscript.endTime ?? conferenceRecord?.endTime;
        const durationMs = this.ComputeIsoDurationMs(startIso, endIso);

        return {
            SourceKey: this.SourceKey,
            MeetingProviderID: credential.Provider.ID || MEETING_PROVIDER_IDS.GOOGLE_MEET,
            ExternalTranscriptKey: externalKey,
            ExternalMeetingID: recordPath,
            Title: request.Title ?? null,
            Format: 'json',
            DurationMs: durationMs,
            RecordedAtISO: endIso ?? startIso ?? null,
            ProviderMetadata: {
                conferenceRecordName: recordPath,
                transcriptName: transcriptPath,
            },
        };
    }

    protected override async FetchTranscript(
        reference: TranscriptSourceReference,
        credential: ResolvedMeetingCredential | null,
        contextUser: UserInfo
    ): Promise<TranscriptFetchPayload> {
        if (!credential) {
            throw new Error('GoogleMeetTranscriptSource requires resolved credentials to fetch transcript entries.');
        }

        const target = this.targetsByRef.get(reference.ExternalTranscriptKey);
        if (!target) {
            throw new Error(
                `No Google Meet transcript target is cached for '${reference.ExternalTranscriptKey}'. Call FindTranscript first.`
            );
        }

        const accessToken = await this.getAccessToken(credential, contextUser);

        // Resolve participant display names for speaker attribution
        const participants = await this.listParticipants(target.conferenceRecordName, accessToken);
        const namesByResource = new Map<string, string>();
        for (const p of participants) {
            if (!p.name) {
                continue;
            }
            const displayName =
                p.signedinUser?.displayName?.trim() ||
                p.anonymousUser?.displayName?.trim() ||
                p.phoneUser?.displayName?.trim() ||
                null;
            if (displayName) {
                namesByResource.set(p.name, displayName);
            }
        }

        // Paginate /v2/{transcriptName}/entries and FAIL CLOSED if nextPageToken remains after MaxEntryPages
        // so we never silently persist a truncated transcript as 'Ready'.
        const entries: GoogleMeetTranscriptEntryInput[] = [];
        let pageToken: string | undefined;
        let detectedLanguage: string | null = null;
        const maxPages = this.MaxEntryPages;

        for (let page = 0; page < maxPages; page++) {
            const query = new URLSearchParams({ pageSize: '100' });
            if (pageToken) {
                query.set('pageToken', pageToken);
            }
            const entriesUrl = `${GOOGLE_MEET_API_BASE}/${target.transcriptName}/entries?${query.toString()}`;
            const response = await fetch(entriesUrl, {
                method: 'GET',
                headers: {
                    Authorization: `Bearer ${accessToken}`,
                    Accept: 'application/json',
                },
                signal: AbortSignal.timeout(GOOGLE_REQUEST_TIMEOUT_MS),
            });

            if (!response.ok) {
                const detail = await response.text();
                throw this.BuildSanitizedProviderError('transcript entries fetch', response.status, detail);
            }

            const data = (await response.json()) as GoogleMeetEntriesListResponse;
            for (const entry of data.transcriptEntries ?? []) {
                entries.push(entry);
                if (!detectedLanguage && entry.languageCode?.trim()) {
                    detectedLanguage = entry.languageCode.trim();
                }
            }

            if (!data.nextPageToken) {
                pageToken = undefined;
                break;
            }
            pageToken = data.nextPageToken;
        }

        if (pageToken) {
            throw new Error(
                `Google Meet transcript '${target.transcriptName}' exceeded maximum pagination limit (${maxPages} pages); refusing to persist truncated transcript.`
            );
        }

        const parsed = ParseGoogleMeetTranscriptEntries(entries, namesByResource);

        return {
            Reference: reference,
            Parsed: parsed,
            RawContent: JSON.stringify({ entries }),
            ContentType: 'application/json',
            LanguageCode: detectedLanguage,
            DurationMs: parsed.DurationMs ?? reference.DurationMs ?? null,
        };
    }

    /**
     * Queries Google Meet `conferenceRecords/{id}/recordings`, inspects Drive file metadata
     * (`mimeType`, `size`, `name`) for each generated `driveDestination.file`, and maps audio/video
     * recordings to {@link MeetingRecordingDescriptor} entries.
     */
    public override async FetchRecordingCatalog(
        request: TranscriptMeetingRequest,
        credential: ResolvedMeetingCredential | null,
        contextUser: UserInfo,
        pinnedInstance?: PinnedMeetingInstance | null
    ): Promise<MeetingRecordingDescriptor[]> {
        if (!credential) {
            return [];
        }

        const meetToken = await this.getAccessToken(credential, contextUser);
        let recordPath: string | null = null;
        if (pinnedInstance?.InstanceID) {
            recordPath = normalizeResourcePath(pinnedInstance.InstanceID, 'conferenceRecords/');
        } else {
            const conferenceRecord = await this.resolveConferenceRecord(request, meetToken);
            if (conferenceRecord?.name) {
                recordPath = normalizeResourcePath(conferenceRecord.name, 'conferenceRecords/');
            }
        }
        if (!recordPath) {
            return [];
        }

        const recordingsUrl = `${GOOGLE_MEET_API_BASE}/${recordPath}/recordings`;
        const response = await fetch(recordingsUrl, {
            method: 'GET',
            headers: {
                Authorization: `Bearer ${meetToken}`,
                Accept: 'application/json',
            },
            signal: AbortSignal.timeout(GOOGLE_REQUEST_TIMEOUT_MS),
        });

        if (response.status === 404) {
            return [];
        }
        if (!response.ok) {
            const detail = await response.text();
            throw this.BuildSanitizedProviderError('recordings lookup', response.status, detail);
        }

        const data = (await response.json()) as GoogleMeetRecordingsListResponse;
        const readyRecordings = (data.recordings ?? []).filter(
            (rec) =>
                Boolean(rec.driveDestination?.file?.trim()) &&
                (!rec.state || rec.state === 'FILE_GENERATED')
        );
        if (readyRecordings.length === 0) {
            return [];
        }

        const driveToken = await this.getDriveAccessToken(credential, contextUser);
        const descriptors: MeetingRecordingDescriptor[] = [];

        for (const rec of readyRecordings) {
            const fileId = rec.driveDestination!.file!.trim();
            if (!/^[A-Za-z0-9_-]+$/.test(fileId)) {
                throw new Error(`Invalid Google Drive file identifier '${fileId}' returned by Google Meet.`);
            }

            const driveMeta = await this.fetchDriveFileMetadata(fileId, driveToken);
            const classified = classifyGoogleDriveRecording(driveMeta);
            const parsedSize = driveMeta?.size !== undefined ? Number(driveMeta.size) : Number.NaN;
            const durationMs = this.ComputeIsoDurationMs(rec.startTime, rec.endTime);

            descriptors.push({
                ProviderRecordingID: rec.name?.trim() || fileId,
                MediaKind: classified.MediaKind,
                RecordingType: classified.MediaKind === 'audio' ? 'meet_audio' : 'meet_recording',
                FileExtension: classified.FileExtension,
                MimeType: classified.MimeType,
                SizeBytes: Number.isFinite(parsedSize) && parsedSize >= 0 ? parsedSize : undefined,
                DownloadUrl: `${GOOGLE_DRIVE_API_BASE}/files/${encodeURIComponent(fileId)}?alt=media`,
                RecordingStart: rec.startTime,
                RecordingEnd: rec.endTime,
                DurationMs: durationMs ?? undefined,
                ProviderMetadata: {
                    conferenceRecordName: recordPath,
                    driveFileId: fileId,
                    ...(driveMeta?.name ? { driveFileName: driveMeta.name } : {}),
                },
            });
        }

        return descriptors;
    }

    /**
     * Downloads a Google Meet recording from Google Drive (`/drive/v3/files/{fileId}?alt=media`)
     * with strict `www.googleapis.com` / `*.googleusercontent.com` host validation and bounded bytes.
     */
    public override async DownloadRecordingContent(
        descriptor: MeetingRecordingDescriptor,
        credential: ResolvedMeetingCredential | null,
        contextUser: UserInfo,
        maxBytes?: number
    ): Promise<DownloadedRecordingContent> {
        if (!credential) {
            throw new Error('GoogleMeetTranscriptSource requires resolved credentials to download recordings.');
        }

        const driveToken = await this.getDriveAccessToken(credential, contextUser);
        return DownloadBoundedRecording({
            DownloadUrl: descriptor.DownloadUrl,
            AccessToken: driveToken,
            Policy: GOOGLE_RECORDING_HOST_POLICY,
            FallbackMimeType: descriptor.MimeType,
            MaxBytes: maxBytes,
            BuildError: (actionLabel, status, detail) =>
                this.BuildSanitizedProviderError(actionLabel, status, detail),
        });
    }

    private async getDriveAccessToken(
        credential: ResolvedMeetingCredential,
        contextUser: UserInfo
    ): Promise<string> {
        if (credential.Mode === 'UserOAuth') {
            const token = credential.UserAccessToken?.trim();
            if (!token) {
                throw new Error('Per-user Google OAuth connection does not contain a valid access token.');
            }
            return token;
        }
        const subjectEmail = this.resolveDelegatedSubjectEmail(credential, contextUser);
        return this.getDwdTokenForSubject(credential, subjectEmail, GOOGLE_DRIVE_READONLY_SCOPE);
    }

    private async fetchDriveFileMetadata(
        fileId: string,
        driveAccessToken: string
    ): Promise<GoogleDriveFileMetadata | null> {
        const metaUrl = `${GOOGLE_DRIVE_API_BASE}/files/${encodeURIComponent(fileId)}?fields=id,name,mimeType,size`;
        const resp = await fetch(metaUrl, {
            method: 'GET',
            headers: {
                Authorization: `Bearer ${driveAccessToken}`,
                Accept: 'application/json',
            },
            signal: AbortSignal.timeout(GOOGLE_REQUEST_TIMEOUT_MS),
        });
        if (!resp.ok) {
            return null;
        }
        return (await resp.json()) as GoogleDriveFileMetadata;
    }

    private async resolveConferenceRecord(
        request: TranscriptMeetingRequest,
        accessToken: string
    ): Promise<GoogleConferenceRecord | null> {
        const directId = request.ExternalMeetingID?.trim();
        if (directId && directId.startsWith('conferenceRecords/')) {
            const recordPath = normalizeResourcePath(directId, 'conferenceRecords/');
            const resp = await fetch(`${GOOGLE_MEET_API_BASE}/${recordPath}`, {
                method: 'GET',
                headers: {
                    Authorization: `Bearer ${accessToken}`,
                    Accept: 'application/json',
                },
                signal: AbortSignal.timeout(GOOGLE_REQUEST_TIMEOUT_MS),
            });
            if (resp.status === 404) {
                return null;
            }
            if (!resp.ok) {
                const detail = await resp.text();
                throw this.BuildSanitizedProviderError('conferenceRecord lookup', resp.status, detail);
            }
            return (await resp.json()) as GoogleConferenceRecord;
        }

        const meetingCode =
            (directId && /^[a-z]{3}-[a-z]{4}-[a-z]{3}$/i.test(directId) ? directId.toLowerCase() : null) ??
            ExtractGoogleMeetCodeFromUrl(request.JoinUrl);
        if (!meetingCode) {
            return null;
        }

        const query = new URLSearchParams({
            filter: `space.meeting_code="${meetingCode}"`,
            pageSize: '5',
        });
        const resp = await fetch(`${GOOGLE_MEET_API_BASE}/conferenceRecords?${query.toString()}`, {
            method: 'GET',
            headers: {
                Authorization: `Bearer ${accessToken}`,
                Accept: 'application/json',
            },
            signal: AbortSignal.timeout(GOOGLE_REQUEST_TIMEOUT_MS),
        });

        if (resp.status === 404) {
            return null;
        }
        if (!resp.ok) {
            const detail = await resp.text();
            throw this.BuildSanitizedProviderError('conferenceRecords list', resp.status, detail);
        }

        const list = (await resp.json()) as GoogleConferenceRecordsListResponse;
        const records = list.conferenceRecords ?? [];
        if (records.length === 0) {
            return null;
        }

        // Most recent conference record first
        records.sort((a, b) => {
            const aMs = a.startTime ? Date.parse(a.startTime) : 0;
            const bMs = b.startTime ? Date.parse(b.startTime) : 0;
            return bMs - aMs;
        });
        return records[0];
    }

    private async listParticipants(
        conferenceRecordPath: string,
        accessToken: string
    ): Promise<GoogleMeetParticipant[]> {
        const participants: GoogleMeetParticipant[] = [];
        let pageToken: string | undefined;

        for (let page = 0; page < GOOGLE_MAX_PARTICIPANT_PAGES; page++) {
            const query = new URLSearchParams({ pageSize: '100' });
            if (pageToken) {
                query.set('pageToken', pageToken);
            }
            const resp = await fetch(
                `${GOOGLE_MEET_API_BASE}/${conferenceRecordPath}/participants?${query.toString()}`,
                {
                    method: 'GET',
                    headers: {
                        Authorization: `Bearer ${accessToken}`,
                        Accept: 'application/json',
                    },
                    signal: AbortSignal.timeout(GOOGLE_REQUEST_TIMEOUT_MS),
                }
            );
            if (!resp.ok) {
                break;
            }
            const data = (await resp.json()) as GoogleMeetParticipantsListResponse;
            participants.push(...(data.participants ?? []));
            if (!data.nextPageToken) {
                break;
            }
            pageToken = data.nextPageToken;
        }

        return participants;
    }

    /**
     * F22: Queries authoritative Google Calendar events for this meeting code so invited attendees
     * who did not join still pass authorization.
     *
     * Security invariants:
     * - Under `OrgCredential` DWD, NEVER queries the unjoined caller's own calendar (preventing
     *   self-created/imported event forgery) and NEVER uses caller-supplied `OrganizerEmail`.
     *   Instead queries calendars of verified joined conference participants returned by Meet API
     *   and requires `item.organizer.email` to match a verified joined participant.
     * - Rejects cancelled events, missing/mismatched `start` timestamps, and `declined` attendees.
     * - Gracefully returns `[]` if Calendar API scope is unavailable.
     */
    private async fetchCalendarInvitedParticipants(
        request: TranscriptMeetingRequest,
        credential: ResolvedMeetingCredential,
        contextUser: UserInfo,
        conferenceRecord: GoogleConferenceRecord | null,
        meetAccessToken: string,
        joinedParticipants: readonly MeetingParticipantInfo[]
    ): Promise<MeetingParticipantInfo[]> {
        const meetingCode = await this.resolveMeetingCodeForCalendar(request, conferenceRecord, meetAccessToken);
        if (!meetingCode) {
            return [];
        }

        const joinedEmails = new Set<string>();
        for (const p of joinedParticipants) {
            const email = p.Email?.trim().toLowerCase();
            if (email && email.includes('@')) {
                joinedEmails.add(email);
            }
        }

        const callerEmails = new Set<string>();
        if (contextUser.Email?.trim()) {
            callerEmails.add(contextUser.Email.trim().toLowerCase());
        }
        for (const ext of credential.VerifiedExternalEmails ?? []) {
            if (ext?.trim()) {
                callerEmails.add(ext.trim().toLowerCase());
            }
        }

        // If the caller already joined, joinedParticipants already covers authorization.
        for (const ce of callerEmails) {
            if (joinedEmails.has(ce)) {
                return [];
            }
        }

        /** Maximum distinct joined-participant calendars queried to bound DWD fan-out per lookup. */
        const maxSubjectLookups = 3;
        /** Maximum Calendar events pages fetched per subject to cover recurring series safely. */
        const maxCalendarPages = 5;

        const targetSubjects: string[] = [];
        if (credential.Mode === 'UserOAuth') {
            targetSubjects.push('__user_oauth__');
        } else {
            for (const email of joinedEmails) {
                if (!callerEmails.has(email)) {
                    targetSubjects.push(email);
                    if (targetSubjects.length >= maxSubjectLookups) {
                        break;
                    }
                }
            }
        }
        if (targetSubjects.length === 0) {
            return [];
        }

        const conferenceStartMs = conferenceRecord?.startTime ? Date.parse(conferenceRecord.startTime) : Number.NaN;
        const invited: MeetingParticipantInfo[] = [];

        for (const subject of targetSubjects) {
            let calendarToken: string;
            try {
                calendarToken =
                    subject === '__user_oauth__'
                        ? meetAccessToken
                        : await this.getDwdTokenForSubject(
                              credential,
                              subject,
                              GOOGLE_CALENDAR_EVENTS_READONLY_SCOPE
                          );
            } catch {
                continue;
            }

            let nextPageToken: string | undefined;
            for (let page = 0; page < maxCalendarPages; page++) {
                const query = new URLSearchParams({
                    q: meetingCode,
                    singleEvents: 'true',
                    maxResults: '50',
                });
                if (nextPageToken) {
                    query.set('pageToken', nextPageToken);
                }
                const resp = await fetch(`${GOOGLE_CALENDAR_API_BASE}/calendars/primary/events?${query.toString()}`, {
                    method: 'GET',
                    headers: {
                        Authorization: `Bearer ${calendarToken}`,
                        Accept: 'application/json',
                    },
                    signal: AbortSignal.timeout(GOOGLE_REQUEST_TIMEOUT_MS),
                });
                if (!resp.ok) {
                    break;
                }

                const data = (await resp.json()) as GoogleCalendarEventsListResponse;
                for (const item of data.items ?? []) {
                    if (!this.calendarEventMatchesMeetingCode(item, meetingCode, conferenceStartMs)) {
                        continue;
                    }
                    const organizerEmail = item.organizer?.email?.trim() || null;
                    const organizerLower = organizerEmail?.toLowerCase() ?? '';
                    // Under OrgCredential, require the event organizer to be a verified joined
                    // participant so an external invite onto a participant's calendar cannot forge membership.
                    if (credential.Mode === 'OrgCredential' && (!organizerLower || !joinedEmails.has(organizerLower))) {
                        continue;
                    }
                    if (organizerEmail) {
                        invited.push({
                            Email: organizerEmail,
                            DisplayName: item.organizer?.displayName?.trim() || null,
                            Role: 'Host',
                        });
                    }
                    for (const attendee of item.attendees ?? []) {
                        if (attendee.resource || attendee.responseStatus === 'declined') {
                            continue;
                        }
                        const email = attendee.email?.trim() || null;
                        if (email) {
                            invited.push({
                                Email: email,
                                DisplayName: attendee.displayName?.trim() || null,
                                Role: 'Attendee',
                            });
                        }
                    }
                }

                if (!data.nextPageToken) {
                    break;
                }
                nextPageToken = data.nextPageToken;
            }
            if (invited.length > 0) {
                break;
            }
        }

        return invited;
    }

    private async resolveMeetingCodeForCalendar(
        request: TranscriptMeetingRequest,
        conferenceRecord: GoogleConferenceRecord | null,
        meetAccessToken: string
    ): Promise<string | null> {
        const directId = request.ExternalMeetingID?.trim();
        if (directId && /^[a-z]{3}-[a-z]{4}-[a-z]{3}$/i.test(directId)) {
            return directId.toLowerCase();
        }
        const fromUrl = ExtractGoogleMeetCodeFromUrl(request.JoinUrl);
        if (fromUrl) {
            return fromUrl;
        }
        if (conferenceRecord?.space?.startsWith('spaces/')) {
            try {
                const spacePath = normalizeResourcePath(conferenceRecord.space, 'spaces/');
                const resp = await fetch(`${GOOGLE_MEET_API_BASE}/${spacePath}`, {
                    method: 'GET',
                    headers: {
                        Authorization: `Bearer ${meetAccessToken}`,
                        Accept: 'application/json',
                    },
                    signal: AbortSignal.timeout(GOOGLE_REQUEST_TIMEOUT_MS),
                });
                if (resp.ok) {
                    const space = (await resp.json()) as GoogleMeetSpaceResource;
                    const code = space.meetingCode?.trim().toLowerCase() ?? '';
                    if (/^[a-z]{3}-[a-z]{4}-[a-z]{3}$/.test(code)) {
                        return code;
                    }
                }
            } catch {
                return null;
            }
        }
        return null;
    }

    private calendarEventMatchesMeetingCode(
        item: GoogleCalendarEventItem,
        meetingCode: string,
        conferenceStartMs: number
    ): boolean {
        if (item.status === 'cancelled') {
            return false;
        }
        const urls: string[] = [];
        if (item.hangoutLink) {
            urls.push(item.hangoutLink);
        }
        for (const ep of item.conferenceData?.entryPoints ?? []) {
            if (ep.uri) {
                urls.push(ep.uri);
            }
        }
        const codeMatched = urls.some((u) => ExtractGoogleMeetCodeFromUrl(u) === meetingCode);
        if (!codeMatched) {
            return false;
        }
        if (Number.isFinite(conferenceStartMs)) {
            const rawStart = item.start?.dateTime ?? item.start?.date;
            if (!rawStart) {
                return false;
            }
            const eventStartMs = Date.parse(rawStart);
            if (
                !Number.isFinite(eventStartMs) ||
                Math.abs(eventStartMs - conferenceStartMs) > GOOGLE_CALENDAR_EVENT_MATCH_WINDOW_MS
            ) {
                return false;
            }
        }
        return true;
    }

    /**
     * F22: Derives the Google Workspace DWD delegation subject strictly on the server from
     * `contextUser`'s verified identity (`VerifiedExternalEmails` or `contextUser.Email`).
     * Caller-supplied `request.OrganizerEmail` is NEVER used as a delegation subject.
     */
    private resolveDelegatedSubjectEmail(
        credential: ResolvedMeetingCredential,
        contextUser: UserInfo
    ): string {
        const verifiedExternal = credential.VerifiedExternalEmails?.find(
            (e) => typeof e === 'string' && e.trim().includes('@')
        )?.trim();
        const userEmail = contextUser.Email?.trim();
        const subjectEmail = verifiedExternal || (userEmail && userEmail.includes('@') ? userEmail : '');

        if (!subjectEmail) {
            throw new TranscriptAuthorizationError(
                'Google Workspace Domain-Wide Delegation requires a verified server-side user email address.'
            );
        }
        return subjectEmail;
    }

    private async getAccessToken(
        credential: ResolvedMeetingCredential,
        contextUser: UserInfo
    ): Promise<string> {
        if (credential.Mode === 'UserOAuth') {
            const token = credential.UserAccessToken?.trim();
            if (!token) {
                throw new Error('Per-user Google OAuth connection does not contain a valid access token.');
            }
            return token;
        }

        const subjectEmail = this.resolveDelegatedSubjectEmail(credential, contextUser);
        return this.getDwdTokenForSubject(credential, subjectEmail, GOOGLE_MEET_READONLY_SCOPE);
    }

    private async getDwdTokenForSubject(
        credential: ResolvedMeetingCredential,
        subjectEmail: string,
        scope: string
    ): Promise<string> {
        const values = credential.OrgCredentialValues;
        const serviceAccountEmail = this.ReadOrgCredentialValue(
            values,
            'service_account_email',
            'client_email',
            'serviceAccountEmail'
        );
        const privateKeyPem = this.ReadOrgCredentialValue(values, 'private_key', 'privateKey');

        if (!serviceAccountEmail || !privateKeyPem) {
            throw new Error(
                'Google Workspace Domain-Wide Delegation credential is missing required fields (service_account_email, private_key).'
            );
        }

        const cacheKey = `${serviceAccountEmail}:${subjectEmail.toLowerCase()}:${scope}`;
        const cached = googleDwdTokenCache.get(cacheKey);
        if (cached && cached.expiresAtMs > Date.now()) {
            return cached.accessToken;
        }

        const assertion = CreateGoogleServiceAccountJwt({
            ServiceAccountEmail: serviceAccountEmail,
            PrivateKeyPem: privateKeyPem,
            SubjectEmail: subjectEmail,
            Scope: scope,
        });

        const body = new URLSearchParams({
            grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
            assertion,
        });

        const response = await fetch(GOOGLE_OAUTH_TOKEN_URL, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/x-www-form-urlencoded',
            },
            body: body.toString(),
            signal: AbortSignal.timeout(GOOGLE_REQUEST_TIMEOUT_MS),
        });

        if (!response.ok) {
            const detail = await response.text();
            throw this.BuildSanitizedProviderError('Workspace DWD token exchange', response.status, detail);
        }

        const data = (await response.json()) as GoogleOAuthTokenResponse;
        if (!data.access_token) {
            throw new Error('Google Workspace DWD token response did not include access_token.');
        }

        const ttlMs = Math.max(0, (Number(data.expires_in) || 3600) * 1000 - GOOGLE_TOKEN_SAFETY_MARGIN_MS);
        googleDwdTokenCache.set(cacheKey, {
            accessToken: data.access_token,
            expiresAtMs: Date.now() + ttlMs,
        });
        return data.access_token;
    }
}
