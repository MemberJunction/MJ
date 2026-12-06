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
} from './base-transcript-source';
import type { ResolvedMeetingCredential } from './meeting-provider-credentials';
import { ParseWebVttTranscript } from './transcript-parsing';

const ZOOM_API_BASE = 'https://api.zoom.us/v2';
const ZOOM_OAUTH_TOKEN_URL = 'https://zoom.us/oauth/token';
const ZOOM_REQUEST_TIMEOUT_MS = 15000;
const ZOOM_TOKEN_SAFETY_MARGIN_MS = 60000;
const ZOOM_ERROR_DETAIL_MAX_CHARS = 500;
const ZOOM_MAX_PARTICIPANT_PAGES = 10;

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

interface ZoomCachedRecordingInstance {
    meetingId: string;
    instanceUuid: string;
    topic: string | null;
    hostEmail: string | null;
    durationMinutes: number | null;
    transcriptFile: ZoomRecordingFile;
    trustedDownloadUrl: string;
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
            throw new Error(
                `Zoom recordings lookup failed (${response.status}): ${detail.slice(0, ZOOM_ERROR_DETAIL_MAX_CHARS)}`
            );
        }

        const data = (await response.json()) as ZoomRecordingsResponse;
        const files = data.recording_files ?? [];
        const transcriptFile = files.find((file) => {
            const fileType = (file.file_type ?? '').toUpperCase();
            const recordingType = (file.recording_type ?? '').toLowerCase();
            const isTranscript = fileType === 'TRANSCRIPT' || recordingType === 'audio_transcript';
            if (!isTranscript) {
                return false;
            }
            const status = (file.status ?? 'completed').toLowerCase();
            return status === 'completed' && Boolean(file.download_url);
        });

        if (!transcriptFile?.download_url) {
            return null;
        }

        // Require an exact occurrence UUID under OrgCredential; fail closed if Zoom omitted `uuid`.
        const instanceUuid = data.uuid?.trim() || (!/^\d{9,12}$/.test(zoomMeetingId) ? zoomMeetingId : '');
        if (!instanceUuid) {
            return null;
        }

        const trustedDownloadUrl = assertTrustedZoomDownloadUrl(transcriptFile.download_url).toString();
        this.pinnedRecordingsByUuid.set(instanceUuid, {
            meetingId: String(data.id ?? zoomMeetingId),
            instanceUuid,
            topic: data.topic ?? request.Title ?? null,
            hostEmail: data.host_email?.trim() || null,
            durationMinutes: typeof data.duration === 'number' && data.duration > 0 ? data.duration : null,
            transcriptFile,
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
        const seenEmails = new Set<string>();

        const addParticipant = (info: MeetingParticipantInfo): void => {
            const emailLower = info.Email?.trim().toLowerCase() ?? '';
            if (emailLower && seenEmails.has(emailLower)) {
                return;
            }
            if (emailLower) {
                seenEmails.add(emailLower);
            }
            participants.push(info);
        };

        const cachedRecording = this.pinnedRecordingsByUuid.get(instanceUuid);
        if (cachedRecording?.hostEmail) {
            addParticipant({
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
                addParticipant({
                    Email: hostEmail,
                    ExternalUserID: pastData.host_id ?? null,
                    Role: 'Host',
                });
            }
        }

        // 2. Paginate past_meetings/{encodedUuid}/participants strictly for THAT exact occurrence UUID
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
                    addParticipant({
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

        return participants;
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

        const cached = this.pinnedRecordingsByUuid.get(pinnedInstance.InstanceID);
        if (!cached) {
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
            throw new Error(
                `Zoom transcript download failed (${finalResponse.status}): ${detail.slice(0, ZOOM_ERROR_DETAIL_MAX_CHARS)}`
            );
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

        const values = credential.OrgCredentialValues ?? {};
        const clientId = (values.client_id ?? values.clientId ?? '').trim();
        const clientSecret = (values.client_secret ?? values.clientSecret ?? '').trim();
        const accountId = (values.account_id ?? values.accountId ?? '').trim();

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
            throw new Error(
                `Zoom Server-to-Server OAuth token request failed (${response.status}): ${detail.slice(0, ZOOM_ERROR_DETAIL_MAX_CHARS)}`
            );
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
