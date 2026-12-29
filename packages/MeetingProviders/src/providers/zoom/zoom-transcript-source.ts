import type { UserInfo } from '@memberjunction/core';
import { ClassifyJoinUrl } from '@memberjunction/ai-bridge-server';
import { MEETING_PROVIDER_IDS } from '@memberjunction/core-entities';
import { RegisterClass } from '@memberjunction/global';
import {
    BaseTranscriptSource,
    type MeetingParticipantInfo,
    type PinnedMeetingInstance,
    type TranscriptFetchPayload,
    type TranscriptMeetingRequest,
    type TranscriptSourceReference,
} from '../../base/base-transcript-source.js';
import type { ResolvedMeetingCredential } from '../../base/meeting-provider-credentials.js';
import {
    DownloadBoundedRecording,
    ZOOM_RECORDING_HOST_POLICY,
} from '../../base/meeting-recording-download.js';
import type {
    DownloadedRecordingContent,
    MeetingRecordingDescriptor,
    MeetingRecordingMediaKind,
} from '../../base/meeting-recording-types.js';
import { ParseWebVttTranscript } from '../../base/transcript-parsing.js';

const ZOOM_API_BASE = 'https://api.zoom.us/v2';
const ZOOM_OAUTH_TOKEN_URL = 'https://zoom.us/oauth/token';
/** Per-request HTTP timeout (15s) for Zoom transcript API calls. */
const ZOOM_REQUEST_TIMEOUT_MS = 15000;
/** Safety buffer (60s) subtracted from Zoom S2S OAuth token TTL before cache expiry. */
const ZOOM_TOKEN_SAFETY_MARGIN_MS = 60000;
/** Upper bound on Zoom past-meeting participant pagination pages (10 * 300 = 3,000 participants). */
const ZOOM_MAX_PARTICIPANT_PAGES = 10;
/** Zoom Personal Meeting ID meeting type constant (4 = PMI; excluded from scheduled invitee lookups). */
const ZOOM_PMI_MEETING_TYPE = 4;
/** Zoom recurring meeting with no fixed time (3); excluded from master-level invitee fallback. */
const ZOOM_RECURRING_NO_FIXED_TIME_TYPE = 3;
/** Zoom recurring meeting with fixed time (8); excluded from master-level invitee fallback. */
const ZOOM_RECURRING_FIXED_TIME_TYPE = 8;
/** Zoom manual registration approval type (1); auto-approval (0) is excluded because anyone with the link can self-register (F22). */
const ZOOM_MANUAL_APPROVAL_TYPE = 1;

interface ZoomTokenResponse {
    access_token?: string;
    token_type?: string;
    expires_in?: number;
}

interface ZoomRecordingFile {
    id?: string;
    file_type?: string;
    recording_type?: string;
    status?: string;
    file_size?: number;
    download_url?: string;
    recording_start?: string;
    recording_end?: string;
}

interface ZoomRecordingsResponse {
    id?: number | string;
    uuid?: string;
    topic?: string;
    duration?: number;
    host_email?: string;
    recording_files?: ZoomRecordingFile[];
}

interface ZoomUserDetailsResponse {
    id?: string;
    email?: string;
    first_name?: string;
    last_name?: string;
}

interface ZoomPastParticipant {
    id?: string;
    user_id?: string;
    name?: string;
    user_email?: string;
}

interface ZoomPastParticipantsResponse {
    next_page_token?: string;
    participants?: ZoomPastParticipant[];
}

interface ZoomCachedToken {
    accessToken: string;
    expiresAtMs: number;
}

interface ZoomPastMeetingDetailsResponse {
    uuid?: string;
    id?: number | string;
    topic?: string;
    host_id?: string;
    user_email?: string;
    host_email?: string;
}

interface ZoomScheduledMeetingDetailsResponse {
    id?: number | string;
    type?: number;
    host_email?: string;
    settings?: {
        use_pmi?: boolean;
        approval_type?: number;
        alternative_hosts?: string;
        meeting_invitees?: Array<{ email?: string }>;
    };
}

interface ZoomRegistrantsResponse {
    next_page_token?: string;
    registrants?: Array<{
        id?: string;
        email?: string;
        first_name?: string;
        last_name?: string;
    }>;
}

interface ZoomCachedRecordingInstance {
    meetingId: string;
    instanceUuid: string;
    topic: string | null;
    hostEmail: string | null;
    durationMinutes: number | null;
    recordingFiles: ZoomRecordingFile[];
    transcriptFile: ZoomRecordingFile | null;
    trustedDownloadUrl: string | null;
}

const ZOOM_VIDEO_RECORDING_TYPES = new Set<string>([
    'shared_screen_with_speaker_view',
    'shared_screen_with_gallery_view',
    'shared_screen_with_speaker_view(cc)',
    'active_speaker',
    'gallery_view',
    'shared_screen',
    'speaker_view',
]);

const ZOOM_AUDIO_RECORDING_TYPES = new Set<string>([
    'audio_only',
    'audio_interpretation',
]);

function findCompletedTranscriptFile(files: readonly ZoomRecordingFile[]): ZoomRecordingFile | undefined {
    return files.find((file) => {
        const fileType = (file.file_type ?? '').toUpperCase();
        const recordingType = (file.recording_type ?? '').toLowerCase();
        const isTranscript = fileType === 'TRANSCRIPT' || recordingType === 'audio_transcript';
        if (!isTranscript) {
            return false;
        }
        const status = (file.status ?? 'completed').toLowerCase();
        return status === 'completed' && Boolean(file.download_url);
    });
}

function classifyZoomRecordingFile(
    file: ZoomRecordingFile
): { MediaKind: MeetingRecordingMediaKind; FileExtension: string; MimeType: string } | null {
    const fileType = (file.file_type ?? '').trim().toUpperCase();
    const recordingType = (file.recording_type ?? '').trim().toLowerCase();

    if (fileType === 'TRANSCRIPT' || recordingType === 'audio_transcript') {
        return { MediaKind: 'transcript', FileExtension: 'vtt', MimeType: 'text/vtt' };
    }
    if (ZOOM_AUDIO_RECORDING_TYPES.has(recordingType) || fileType === 'M4A' || fileType === 'MP3' || fileType === 'WAV') {
        if (fileType === 'MP3') {
            return { MediaKind: 'audio', FileExtension: 'mp3', MimeType: 'audio/mpeg' };
        }
        if (fileType === 'WAV') {
            return { MediaKind: 'audio', FileExtension: 'wav', MimeType: 'audio/wav' };
        }
        return { MediaKind: 'audio', FileExtension: 'm4a', MimeType: 'audio/mp4' };
    }
    if (fileType === 'MP4' || ZOOM_VIDEO_RECORDING_TYPES.has(recordingType)) {
        return { MediaKind: 'video', FileExtension: 'mp4', MimeType: 'video/mp4' };
    }
    return null;
}

/**
 * Encodes a Zoom meeting instance UUID for path parameters: Zoom requires double URL-encoding
 * whenever a UUID begins with `/` or contains `//`.
 */
export function EncodeZoomMeetingUuid(uuid: string): string {
    const trimmed = uuid.trim();
    if (trimmed.startsWith('/') || trimmed.includes('//')) {
        return encodeURIComponent(encodeURIComponent(trimmed));
    }
    return encodeURIComponent(trimmed);
}

const zoomS2STokenCache = new Map<string, ZoomCachedToken>();

/** Clears the in-process Zoom Server-to-Server OAuth token cache (useful in unit tests). */
export function ClearZoomTranscriptTokenCache(): void {
    zoomS2STokenCache.clear();
}

/**
 * Extracts a numeric Zoom meeting ID from a Zoom join URL on `zoom.us` or `zoomgov.com`
 * (e.g. `https://us02web.zoom.us/j/12345678901?pwd=...`).
 */
export function ExtractZoomMeetingIdFromUrl(joinUrl: string | null | undefined): string | null {
    if (!joinUrl || ClassifyJoinUrl(joinUrl) !== 'Zoom') {
        return null;
    }
    try {
        const parsed = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(joinUrl.trim()) ? joinUrl.trim() : `https://${joinUrl.trim()}`);
        const match = /\/(?:j|w|wc\/join|s)\/(\d{9,12})(?:\/|$)/i.exec(parsed.pathname);
        return match ? match[1] : null;
    } catch {
        return null;
    }
}

/**
 * Validates that a Zoom download URL is HTTPS and hosted strictly on a Zoom domain
 * (`zoom.us` or `zoomgov.com`) so Bearer credentials are never forwarded to an untrusted host.
 */
function assertTrustedZoomDownloadUrl(rawUrl: string): URL {
    let parsed: URL;
    try {
        parsed = new URL(rawUrl);
    } catch {
        throw new Error('Zoom transcript download URL is malformed.');
    }
    if (parsed.protocol !== 'https:' || ClassifyJoinUrl(parsed.toString()) !== 'Zoom') {
        throw new Error(`Refusing to send Zoom credentials to untrusted host '${parsed.hostname}'.`);
    }
    return parsed;
}

/**
 * Zoom Cloud Recording transcript source (`BaseTranscriptSource`).
 *
 * Supports BOTH:
 * - **Per-user Zoom OAuth (`UserOAuth`)**: uses the calling user's Zoom OAuth Bearer token.
 * - **Organization-wide Server-to-Server OAuth (`OrgCredential`)**: exchanges `account_id`,
 *   `client_id`, and `client_secret` via `grant_type=account_credentials` and relies on
 *   {@link BaseTranscriptSource} to verify host/attendee membership via `FetchMeetingParticipants`
 *   before retrieving or persisting any transcript.
 */
@RegisterClass(BaseTranscriptSource, 'ZoomTranscriptSource')
export class ZoomTranscriptSource extends BaseTranscriptSource {
    private readonly downloadUrlsByRef = new Map<string, string>();
    private readonly pinnedRecordingsByUuid = new Map<string, ZoomCachedRecordingInstance>();

    public override get SourceKey(): string {
        return 'ZoomTranscriptSource';
    }

    public override get ProviderDisplayName(): string {
        return 'Zoom';
    }

    /**
     * Resolves the exact recorded Zoom occurrence UUID ONCE before authorization so recurring
     * meetings and Personal Meeting IDs always check participants against the exact recorded
     * occurrence (never the ambiguous latest numeric meeting occurrence).
     */
    protected override async ResolveMeetingInstance(
        request: TranscriptMeetingRequest,
        credential: ResolvedMeetingCredential | null,
        _contextUser: UserInfo
    ): Promise<PinnedMeetingInstance | null> {
        if (!credential) {
            return null;
        }

        const zoomMeetingId = this.resolveZoomMeetingId(request);
        if (!zoomMeetingId) {
            return null;
        }

        const accessToken = await this.getAccessToken(credential);
        const pathParam = /^\d{9,12}$/.test(zoomMeetingId)
            ? encodeURIComponent(zoomMeetingId)
            : EncodeZoomMeetingUuid(zoomMeetingId);
        const url = `${ZOOM_API_BASE}/meetings/${pathParam}/recordings`;
        const response = await fetch(url, {
            method: 'GET',
            headers: {
                Authorization: `Bearer ${accessToken}`,
                Accept: 'application/json',
            },
            signal: AbortSignal.timeout(ZOOM_REQUEST_TIMEOUT_MS),
        });

        // 404 or 400 (code 3301: recording does not exist yet) means transcript isn't ready yet
        if (response.status === 404) {
            return null;
        }
        if (!response.ok) {
            const detail = await response.text();
            if (response.status === 400 && detail.includes('3301')) {
                return null;
            }
            throw this.BuildSanitizedProviderError('recordings lookup', response.status, detail);
        }

        const data = (await response.json()) as ZoomRecordingsResponse;
        const files = data.recording_files ?? [];
        const transcriptFile = findCompletedTranscriptFile(files);

        const hasCompletedMedia = files.some((file) => {
            const status = (file.status ?? 'completed').toLowerCase();
            return status === 'completed' && Boolean(file.download_url) && classifyZoomRecordingFile(file) !== null;
        });

        if (!transcriptFile?.download_url && !hasCompletedMedia) {
            return null;
        }

        // Require an exact occurrence UUID under OrgCredential; fail closed if Zoom omitted `uuid`.
        const instanceUuid = data.uuid?.trim() || (!/^\d{9,12}$/.test(zoomMeetingId) ? zoomMeetingId : '');
        if (!instanceUuid) {
            return null;
        }

        const trustedDownloadUrl = transcriptFile?.download_url
            ? assertTrustedZoomDownloadUrl(transcriptFile.download_url).toString()
            : null;
        this.pinnedRecordingsByUuid.set(instanceUuid, {
            meetingId: String(data.id ?? zoomMeetingId),
            instanceUuid,
            topic: data.topic ?? request.Title ?? null,
            hostEmail: data.host_email?.trim() || null,
            durationMinutes: typeof data.duration === 'number' && data.duration > 0 ? data.duration : null,
            recordingFiles: files,
            transcriptFile: transcriptFile ?? null,
            trustedDownloadUrl,
        });

        return {
            InstanceID: instanceUuid,
            Title: data.topic ?? request.Title ?? null,
        };
    }

    protected override async FetchMeetingParticipants(
        _request: TranscriptMeetingRequest,
        credential: ResolvedMeetingCredential,
        _contextUser: UserInfo,
        pinnedInstance: PinnedMeetingInstance | null
    ): Promise<readonly MeetingParticipantInfo[]> {
        // Strictly bind org-credential authorization to the exact recorded occurrence UUID.
        const instanceUuid = pinnedInstance?.InstanceID?.trim();
        if (!instanceUuid) {
            return [];
        }

        const encodedUuid = EncodeZoomMeetingUuid(instanceUuid);
        const accessToken = await this.getAccessToken(credential);
        const participants: MeetingParticipantInfo[] = [];

        const cachedRecording = this.pinnedRecordingsByUuid.get(instanceUuid);
        if (cachedRecording?.hostEmail) {
            participants.push({
                Email: cachedRecording.hostEmail,
                Role: 'Host',
            });
        }

        // 1. Query the exact past meeting occurrence metadata for authoritative host email
        const pastMeetingResp = await fetch(`${ZOOM_API_BASE}/past_meetings/${encodedUuid}`, {
            method: 'GET',
            headers: {
                Authorization: `Bearer ${accessToken}`,
                Accept: 'application/json',
            },
            signal: AbortSignal.timeout(ZOOM_REQUEST_TIMEOUT_MS),
        });

        let resolvedPastHostEmail: string | null = null;
        if (pastMeetingResp.ok) {
            const pastData = (await pastMeetingResp.json()) as ZoomPastMeetingDetailsResponse;
            let hostEmail = pastData.user_email?.trim() || pastData.host_email?.trim() || null;
            if (!hostEmail && pastData.host_id) {
                const userResp = await fetch(
                    `${ZOOM_API_BASE}/users/${encodeURIComponent(pastData.host_id)}`,
                    {
                        method: 'GET',
                        headers: {
                            Authorization: `Bearer ${accessToken}`,
                            Accept: 'application/json',
                        },
                        signal: AbortSignal.timeout(ZOOM_REQUEST_TIMEOUT_MS),
                    }
                );
                if (userResp.ok) {
                    const hostUser = (await userResp.json()) as ZoomUserDetailsResponse;
                    hostEmail = hostUser.email?.trim() || null;
                }
            }
            if (hostEmail) {
                resolvedPastHostEmail = hostEmail;
                participants.push({
                    Email: hostEmail,
                    ExternalUserID: pastData.host_id ?? null,
                    Role: 'Host',
                });
            }
        }

        // 2. Include scheduled meeting invitees & approved registrants (F22: invited attendees who did not join)
        if (cachedRecording?.meetingId) {
            const invited = await this.fetchScheduledInvitees(
                cachedRecording.meetingId,
                resolvedPastHostEmail ?? cachedRecording.hostEmail,
                accessToken
            );
            participants.push(...invited);
        }

        // 3. Paginate past_meetings/{encodedUuid}/participants strictly for THAT exact occurrence UUID
        let nextPageToken: string | undefined;
        for (let page = 0; page < ZOOM_MAX_PARTICIPANT_PAGES; page++) {
            const query = new URLSearchParams({ page_size: '300' });
            if (nextPageToken) {
                query.set('next_page_token', nextPageToken);
            }
            const partResp = await fetch(
                `${ZOOM_API_BASE}/past_meetings/${encodedUuid}/participants?${query.toString()}`,
                {
                    method: 'GET',
                    headers: {
                        Authorization: `Bearer ${accessToken}`,
                        Accept: 'application/json',
                    },
                    signal: AbortSignal.timeout(ZOOM_REQUEST_TIMEOUT_MS),
                }
            );

            if (!partResp.ok) {
                break;
            }

            const data = (await partResp.json()) as ZoomPastParticipantsResponse;
            for (const p of data.participants ?? []) {
                const email = p.user_email?.trim() || null;
                if (email) {
                    participants.push({
                        Email: email,
                        DisplayName: p.name?.trim() || null,
                        ExternalUserID: p.id ?? p.user_id ?? null,
                        Role: 'Attendee',
                    });
                }
            }

            if (!data.next_page_token) {
                break;
            }
            nextPageToken = data.next_page_token;
        }

        return this.DeduplicateParticipants(participants);
    }

    /**
     * F22: Queries Zoom scheduled meeting invitees, alternative hosts, and approved registrants
     * for non-PMI meetings so invited attendees who did not join still pass authorization.
     */
    private async fetchScheduledInvitees(
        meetingId: string,
        expectedHostEmail: string | null,
        accessToken: string
    ): Promise<MeetingParticipantInfo[]> {
        if (!/^\d{9,12}$/.test(meetingId)) {
            return [];
        }
        const meetingResp = await fetch(`${ZOOM_API_BASE}/meetings/${encodeURIComponent(meetingId)}`, {
            method: 'GET',
            headers: {
                Authorization: `Bearer ${accessToken}`,
                Accept: 'application/json',
            },
            signal: AbortSignal.timeout(ZOOM_REQUEST_TIMEOUT_MS),
        });
        if (!meetingResp.ok) {
            return [];
        }
        const details = (await meetingResp.json()) as ZoomScheduledMeetingDetailsResponse;
        // F22: Refuse PMI rooms (type 4 or settings.use_pmi) and unpinned recurring series
        // (type 3 no-fixed-time / type 8 fixed-time recurring) whose master invitees/registrants
        // span multiple unrelated occurrences.
        if (
            details.type === ZOOM_PMI_MEETING_TYPE ||
            details.settings?.use_pmi === true ||
            details.type === ZOOM_RECURRING_NO_FIXED_TIME_TYPE ||
            details.type === ZOOM_RECURRING_FIXED_TIME_TYPE
        ) {
            return [];
        }
        // Fail closed unless BOTH scheduled and observed occurrence host emails are present and match.
        const scheduledHost = details.host_email?.trim().toLowerCase() || null;
        const expectedHost = expectedHostEmail?.trim().toLowerCase() || null;
        if (!scheduledHost || !expectedHost || scheduledHost !== expectedHost) {
            return [];
        }

        const invited: MeetingParticipantInfo[] = [];
        for (const inv of details.settings?.meeting_invitees ?? []) {
            const email = inv.email?.trim() || null;
            if (email) {
                invited.push({ Email: email, Role: 'Attendee' });
            }
        }
        if (details.settings?.alternative_hosts) {
            for (const rawHost of details.settings.alternative_hosts.split(/[,;]/)) {
                const email = rawHost.trim();
                if (email && email.includes('@')) {
                    invited.push({ Email: email, Role: 'CoHost' });
                }
            }
        }
        // F22: Only include host-approved registrants when manual approval (approval_type === 1)
        // is enabled. Auto-approval (approval_type === 0) allows uninvited self-registration via
        // link and MUST NOT be treated as an invitation. Paginates up to ZOOM_MAX_PARTICIPANT_PAGES
        // (10 * 300 = 3,000 registrants) to bound API fan-out.
        if (details.settings?.approval_type === ZOOM_MANUAL_APPROVAL_TYPE) {
            let nextRegToken: string | undefined;
            for (let page = 0; page < ZOOM_MAX_PARTICIPANT_PAGES; page++) {
                const regQuery = new URLSearchParams({ status: 'approved', page_size: '300' });
                if (nextRegToken) {
                    regQuery.set('next_page_token', nextRegToken);
                }
                const regResp = await fetch(
                    `${ZOOM_API_BASE}/meetings/${encodeURIComponent(meetingId)}/registrants?${regQuery.toString()}`,
                    {
                        method: 'GET',
                        headers: {
                            Authorization: `Bearer ${accessToken}`,
                            Accept: 'application/json',
                        },
                        signal: AbortSignal.timeout(ZOOM_REQUEST_TIMEOUT_MS),
                    }
                );
                if (!regResp.ok) {
                    break;
                }
                const regData = (await regResp.json()) as ZoomRegistrantsResponse;
                for (const reg of regData.registrants ?? []) {
                    const email = reg.email?.trim() || null;
                    if (email) {
                        const displayName = [reg.first_name?.trim(), reg.last_name?.trim()].filter(Boolean).join(' ') || null;
                        invited.push({
                            Email: email,
                            DisplayName: displayName,
                            ExternalUserID: reg.id ?? null,
                            Role: 'Attendee',
                        });
                    }
                }
                if (!regData.next_page_token) {
                    break;
                }
                nextRegToken = regData.next_page_token;
            }
        }
        return invited;
    }

    protected override async FindTranscript(
        request: TranscriptMeetingRequest,
        credential: ResolvedMeetingCredential | null,
        _contextUser: UserInfo,
        pinnedInstance: PinnedMeetingInstance | null
    ): Promise<TranscriptSourceReference | null> {
        if (!credential || !pinnedInstance?.InstanceID) {
            return null;
        }

        let cached = this.pinnedRecordingsByUuid.get(pinnedInstance.InstanceID);
        if (!cached || !cached.transcriptFile || !cached.trustedDownloadUrl) {
            const refreshed = await this.fetchRecordingsPayload(request, credential, pinnedInstance);
            if (!refreshed) {
                return null;
            }
            const files = refreshed.recording_files ?? [];
            const transcriptFile = findCompletedTranscriptFile(files);
            const trustedDownloadUrl = transcriptFile?.download_url
                ? assertTrustedZoomDownloadUrl(transcriptFile.download_url).toString()
                : null;
            cached = {
                meetingId: String(refreshed.id ?? cached?.meetingId ?? this.resolveZoomMeetingId(request) ?? ''),
                instanceUuid: pinnedInstance.InstanceID,
                topic: refreshed.topic ?? cached?.topic ?? request.Title ?? null,
                hostEmail: refreshed.host_email?.trim() || cached?.hostEmail || null,
                durationMinutes:
                    typeof refreshed.duration === 'number' && refreshed.duration > 0
                        ? refreshed.duration
                        : (cached?.durationMinutes ?? null),
                recordingFiles: files,
                transcriptFile: transcriptFile ?? null,
                trustedDownloadUrl,
            };
            this.pinnedRecordingsByUuid.set(pinnedInstance.InstanceID, cached);
        }

        if (!cached.transcriptFile || !cached.trustedDownloadUrl) {
            return null;
        }

        const refKey = cached.transcriptFile.id
            ? `zoom:${cached.meetingId}:${cached.instanceUuid}:${cached.transcriptFile.id}`
            : `zoom:${cached.meetingId}:${cached.instanceUuid}:transcript`;
        this.downloadUrlsByRef.set(refKey, cached.trustedDownloadUrl);

        return {
            SourceKey: this.SourceKey,
            MeetingProviderID: credential.Provider.ID || MEETING_PROVIDER_IDS.ZOOM,
            ExternalTranscriptKey: refKey,
            ExternalMeetingID: cached.instanceUuid,
            Title: cached.topic ?? request.Title ?? null,
            Format: 'vtt',
            DurationMs: cached.durationMinutes ? cached.durationMinutes * 60 * 1000 : null,
            RecordedAtISO:
                cached.transcriptFile.recording_end ?? cached.transcriptFile.recording_start ?? null,
            ProviderMetadata: {
                zoomMeetingId: cached.meetingId,
                zoomInstanceUuid: cached.instanceUuid,
                ...(cached.transcriptFile.id ? { recordingFileId: cached.transcriptFile.id } : {}),
            },
        };
    }

    protected override async FetchTranscript(
        reference: TranscriptSourceReference,
        credential: ResolvedMeetingCredential | null,
        _contextUser: UserInfo
    ): Promise<TranscriptFetchPayload> {
        if (!credential) {
            throw new Error('ZoomTranscriptSource requires resolved credentials to download transcripts.');
        }

        const downloadUrl = this.downloadUrlsByRef.get(reference.ExternalTranscriptKey);
        if (!downloadUrl) {
            throw new Error(
                `No Zoom transcript download URL is cached for '${reference.ExternalTranscriptKey}'. Call FindTranscript first.`
            );
        }

        const trustedUrl = assertTrustedZoomDownloadUrl(downloadUrl);
        const accessToken = await this.getAccessToken(credential);
        const response = await fetch(trustedUrl.toString(), {
            method: 'GET',
            headers: {
                Authorization: `Bearer ${accessToken}`,
                Accept: 'text/vtt, text/plain, */*',
            },
            redirect: 'manual',
            signal: AbortSignal.timeout(ZOOM_REQUEST_TIMEOUT_MS),
        });

        // Follow at most one verified Zoom-domain redirect (Zoom cloud recording downloads frequently redirect to zoom.us CDN)
        let finalResponse = response;
        if (response.status >= 300 && response.status < 400) {
            const location = response.headers.get('location');
            if (!location) {
                throw new Error(`Zoom transcript download redirect (${response.status}) missing Location header.`);
            }
            const redirectUrl = assertTrustedZoomDownloadUrl(new URL(location, trustedUrl).toString());
            finalResponse = await fetch(redirectUrl.toString(), {
                method: 'GET',
                headers: {
                    Accept: 'text/vtt, text/plain, */*',
                },
                redirect: 'error',
                signal: AbortSignal.timeout(ZOOM_REQUEST_TIMEOUT_MS),
            });
        }

        if (!finalResponse.ok) {
            const detail = await finalResponse.text();
            throw this.BuildSanitizedProviderError('transcript download', finalResponse.status, detail);
        }

        const rawVtt = await finalResponse.text();
        const parsed = ParseWebVttTranscript(rawVtt);

        return {
            Reference: reference,
            Parsed: parsed,
            RawContent: rawVtt,
            ContentType: 'text/vtt',
            DurationMs: parsed.DurationMs ?? reference.DurationMs ?? null,
        };
    }

    /**
     * Extracts downloadable audio (`M4A` / `audio_only`), video (`MP4` / speaker/gallery/screen views),
     * and transcript entries from Zoom `/meetings/{id}/recordings` (`recording_files[]`).
     */
    public override async FetchRecordingCatalog(
        request: TranscriptMeetingRequest,
        credential: ResolvedMeetingCredential | null,
        _contextUser: UserInfo,
        pinnedInstance?: PinnedMeetingInstance | null
    ): Promise<MeetingRecordingDescriptor[]> {
        if (!credential) {
            return [];
        }

        const cached = pinnedInstance?.InstanceID
            ? this.pinnedRecordingsByUuid.get(pinnedInstance.InstanceID)
            : undefined;
        let files: ZoomRecordingFile[];
        let meetingId: string;
        let instanceUuid: string;

        if (cached) {
            files = cached.recordingFiles;
            meetingId = cached.meetingId;
            instanceUuid = cached.instanceUuid;
        } else {
            const loaded = await this.fetchRecordingsPayload(request, credential, pinnedInstance);
            if (!loaded) {
                return [];
            }
            files = loaded.recording_files ?? [];
            meetingId = String(loaded.id ?? this.resolveZoomMeetingId(request) ?? '');
            instanceUuid = loaded.uuid?.trim() || pinnedInstance?.InstanceID || meetingId;
        }

        return this.mapZoomRecordingFilesToDescriptors(files, meetingId, instanceUuid);
    }

    /**
     * Downloads a Zoom cloud recording file using Zoom Bearer authentication with strict
     * `*.zoom.us` / `*.zoomgov.com` host validation and bounded byte streaming.
     */
    public override async DownloadRecordingContent(
        descriptor: MeetingRecordingDescriptor,
        credential: ResolvedMeetingCredential | null,
        _contextUser: UserInfo,
        maxBytes?: number
    ): Promise<DownloadedRecordingContent> {
        if (!credential) {
            throw new Error('ZoomTranscriptSource requires resolved credentials to download recordings.');
        }

        const accessToken = await this.getAccessToken(credential);
        return DownloadBoundedRecording({
            DownloadUrl: descriptor.DownloadUrl,
            AccessToken: accessToken,
            Policy: ZOOM_RECORDING_HOST_POLICY,
            FallbackMimeType: descriptor.MimeType,
            MaxBytes: maxBytes,
            BuildError: (actionLabel, status, detail) =>
                this.BuildSanitizedProviderError(actionLabel, status, detail),
        });
    }

    private async fetchRecordingsPayload(
        request: TranscriptMeetingRequest,
        credential: ResolvedMeetingCredential,
        pinnedInstance?: PinnedMeetingInstance | null
    ): Promise<ZoomRecordingsResponse | null> {
        const lookupId = pinnedInstance?.InstanceID?.trim() || this.resolveZoomMeetingId(request);
        if (!lookupId) {
            return null;
        }
        const accessToken = await this.getAccessToken(credential);
        const pathParam = /^\d{9,12}$/.test(lookupId)
            ? encodeURIComponent(lookupId)
            : EncodeZoomMeetingUuid(lookupId);
        const response = await fetch(`${ZOOM_API_BASE}/meetings/${pathParam}/recordings`, {
            method: 'GET',
            headers: {
                Authorization: `Bearer ${accessToken}`,
                Accept: 'application/json',
            },
            signal: AbortSignal.timeout(ZOOM_REQUEST_TIMEOUT_MS),
        });
        if (response.status === 404) {
            return null;
        }
        if (!response.ok) {
            const detail = await response.text();
            if (response.status === 400 && detail.includes('3301')) {
                return null;
            }
            throw this.BuildSanitizedProviderError('recordings catalog lookup', response.status, detail);
        }
        return (await response.json()) as ZoomRecordingsResponse;
    }

    private mapZoomRecordingFilesToDescriptors(
        files: readonly ZoomRecordingFile[],
        meetingId: string,
        instanceUuid: string
    ): MeetingRecordingDescriptor[] {
        const descriptors: MeetingRecordingDescriptor[] = [];
        for (let i = 0; i < files.length; i++) {
            const file = files[i];
            const status = (file.status ?? 'completed').trim().toLowerCase();
            if (status !== 'completed' || !file.download_url?.trim()) {
                continue;
            }
            const classified = classifyZoomRecordingFile(file);
            if (!classified) {
                continue;
            }
            const recordingType = file.recording_type?.trim() || file.file_type?.trim() || classified.MediaKind;
            const durationMs = this.ComputeIsoDurationMs(file.recording_start, file.recording_end);
            descriptors.push({
                ProviderRecordingID: file.id?.trim() || `${instanceUuid}:${recordingType}:${i + 1}`,
                MediaKind: classified.MediaKind,
                RecordingType: recordingType,
                FileExtension: classified.FileExtension,
                MimeType: classified.MimeType,
                SizeBytes:
                    typeof file.file_size === 'number' && Number.isFinite(file.file_size) && file.file_size >= 0
                        ? file.file_size
                        : undefined,
                DownloadUrl: file.download_url.trim(),
                RecordingStart: file.recording_start,
                RecordingEnd: file.recording_end,
                DurationMs: durationMs ?? undefined,
                ProviderMetadata: {
                    zoomMeetingId: meetingId,
                    zoomInstanceUuid: instanceUuid,
                    ...(file.file_type ? { fileType: file.file_type } : {}),
                    ...(file.recording_type ? { recordingType: file.recording_type } : {}),
                },
            });
        }
        return descriptors;
    }

    private resolveZoomMeetingId(request: TranscriptMeetingRequest): string | null {
        const direct = request.ExternalMeetingID?.trim();
        if (direct && (/^\d{9,12}$/.test(direct) || direct.length >= 8)) {
            return direct;
        }
        return ExtractZoomMeetingIdFromUrl(request.JoinUrl);
    }

    private async getAccessToken(credential: ResolvedMeetingCredential): Promise<string> {
        if (credential.Mode === 'UserOAuth') {
            const token = credential.UserAccessToken?.trim();
            if (!token) {
                throw new Error('Per-user Zoom OAuth connection does not contain a valid access token.');
            }
            return token;
        }

        const values = credential.OrgCredentialValues;
        const clientId = this.ReadOrgCredentialValue(values, 'client_id', 'clientId');
        const clientSecret = this.ReadOrgCredentialValue(values, 'client_secret', 'clientSecret');
        const accountId = this.ReadOrgCredentialValue(values, 'account_id', 'accountId');

        if (!clientId || !clientSecret || !accountId) {
            throw new Error(
                'Zoom Server-to-Server OAuth credential is missing required fields (account_id, client_id, client_secret).'
            );
        }

        const cacheKey = `${accountId}:${clientId}`;
        const cached = zoomS2STokenCache.get(cacheKey);
        if (cached && cached.expiresAtMs > Date.now()) {
            return cached.accessToken;
        }

        const basic = Buffer.from(`${clientId}:${clientSecret}`, 'utf8').toString('base64');
        const tokenUrl = `${ZOOM_OAUTH_TOKEN_URL}?grant_type=account_credentials&account_id=${encodeURIComponent(accountId)}`;
        const response = await fetch(tokenUrl, {
            method: 'POST',
            headers: {
                Authorization: `Basic ${basic}`,
                'Content-Type': 'application/x-www-form-urlencoded',
            },
            signal: AbortSignal.timeout(ZOOM_REQUEST_TIMEOUT_MS),
        });

        if (!response.ok) {
            const detail = await response.text();
            throw this.BuildSanitizedProviderError('Server-to-Server OAuth token request', response.status, detail);
        }

        const data = (await response.json()) as ZoomTokenResponse;
        if (!data.access_token) {
            throw new Error('Zoom OAuth token response did not include access_token.');
        }

        const ttlMs = Math.max(0, (Number(data.expires_in) || 3600) * 1000 - ZOOM_TOKEN_SAFETY_MARGIN_MS);
        zoomS2STokenCache.set(cacheKey, {
            accessToken: data.access_token,
            expiresAtMs: Date.now() + ttlMs,
        });
        return data.access_token;
    }
}
