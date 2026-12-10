import type { UserInfo } from '@memberjunction/core';
import { MEETING_PROVIDER_IDS } from '@memberjunction/core-entities';
import { IsValidUUID, RegisterClass } from '@memberjunction/global';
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
    TEAMS_RECORDING_HOST_POLICY,
} from '../../base/meeting-recording-download.js';
import type {
    DownloadedRecordingContent,
    MeetingRecordingDescriptor,
} from '../../base/meeting-recording-types.js';
import { ParseWebVttTranscript } from '../../base/transcript-parsing.js';

const GRAPH_API_BASE = 'https://graph.microsoft.com/v1.0';
/** Per-request HTTP timeout (15s) for Microsoft Graph transcript API calls. */
const GRAPH_REQUEST_TIMEOUT_MS = 15000;
/** Safety buffer (60s) subtracted from Microsoft Graph app token TTL before cache expiry. */
const GRAPH_TOKEN_SAFETY_MARGIN_MS = 60000;

interface AzureTokenResponse {
    access_token?: string;
    expires_in?: number;
}

interface GraphIdentityUser {
    id?: string;
    displayName?: string;
    userPrincipalName?: string;
}

interface GraphMeetingParticipantInfo {
    upn?: string;
    role?: string;
    identity?: {
        user?: GraphIdentityUser;
    };
}

interface GraphOnlineMeeting {
    id?: string;
    subject?: string;
    joinWebUrl?: string;
    startDateTime?: string;
    endDateTime?: string;
    participants?: {
        organizer?: GraphMeetingParticipantInfo;
        attendees?: GraphMeetingParticipantInfo[];
    };
}

interface GraphOnlineMeetingsListResponse {
    value?: GraphOnlineMeeting[];
}

interface GraphCallTranscript {
    id?: string;
    meetingId?: string;
    createdDateTime?: string;
    transcriptContentUrl?: string;
    endDateTime?: string;
}

interface GraphCallTranscriptsResponse {
    value?: GraphCallTranscript[];
}

interface GraphCallRecording {
    id?: string;
    meetingId?: string;
    createdDateTime?: string;
    endDateTime?: string;
    recordingContentUrl?: string;
    content?: string;
}

interface GraphCallRecordingsResponse {
    value?: GraphCallRecording[];
}

interface GraphAttendanceRecord {
    emailAddress?: string;
    identity?: {
        id?: string;
        displayName?: string;
    };
    role?: string;
}

interface GraphAttendanceReport {
    id?: string;
    attendanceRecords?: GraphAttendanceRecord[];
}

interface GraphAttendanceReportsResponse {
    value?: GraphAttendanceReport[];
}

interface TeamsCachedToken {
    accessToken: string;
    expiresAtMs: number;
}

interface CachedTeamsTranscriptTarget {
    contentUrl: string;
    meetingId: string;
}

const teamsAppTokenCache = new Map<string, TeamsCachedToken>();

/** Clears the in-process Microsoft Graph app-only token cache (useful in unit tests). */
export function ClearTeamsTranscriptTokenCache(): void {
    teamsAppTokenCache.clear();
}

function escapeODataStringLiteral(value: string): string {
    return value.replace(/'/g, "''");
}

function assertTrustedGraphUrl(rawUrl: string): URL {
    let parsed: URL;
    try {
        parsed = new URL(rawUrl);
    } catch {
        throw new Error('Microsoft Graph URL is malformed.');
    }
    if (parsed.protocol !== 'https:' || parsed.hostname.toLowerCase() !== 'graph.microsoft.com') {
        throw new Error(`Refusing to send Microsoft Graph credentials to untrusted host '${parsed.hostname}'.`);
    }
    return parsed;
}

/**
 * Microsoft Teams transcript source (`BaseTranscriptSource`) backed by Microsoft Graph v1.0.
 *
 * Supports BOTH:
 * - **Per-user Microsoft 365 OAuth (`UserOAuth`)**: calls `/v1.0/me/onlineMeetings` with the
 *   user's delegated access token (`OnlineMeetings.Read`, `OnlineMeetingTranscript.Read.All`).
 * - **Organization-wide Azure Service Principal (`OrgCredential`)**: acquires an application
 *   token via `client_credentials` (`OnlineMeetings.Read.All`, `OnlineMeetingTranscript.Read.All`
 *   plus Teams Application Access Policy and tenant `EnableGraphTranscriptAccess = $true`), calls
 *   `/v1.0/users/{organizer}/onlineMeetings`, and relies on {@link BaseTranscriptSource} to verify
 *   host/attendee membership via `FetchMeetingParticipants` before reading any transcript content.
 */
@RegisterClass(BaseTranscriptSource, 'TeamsTranscriptSource')
export class TeamsTranscriptSource extends BaseTranscriptSource {
    private readonly contentTargetsByRef = new Map<string, CachedTeamsTranscriptTarget>();
    private readonly pinnedMeetingsById = new Map<string, { meeting: GraphOnlineMeeting; userScopePath: string }>();

    public override get SourceKey(): string {
        return 'TeamsTranscriptSource';
    }

    public override get ProviderDisplayName(): string {
        return 'Microsoft Teams';
    }

    protected override async ResolveMeetingInstance(
        request: TranscriptMeetingRequest,
        credential: ResolvedMeetingCredential | null,
        contextUser: UserInfo
    ): Promise<PinnedMeetingInstance | null> {
        if (!credential) {
            return null;
        }
        const userScopePath = this.resolveGraphUserPath(request, credential, contextUser);
        if (!userScopePath) {
            return null;
        }
        const accessToken = await this.getAccessToken(credential);
        const meeting = await this.resolveOnlineMeeting(request, userScopePath, accessToken);
        if (!meeting?.id) {
            return null;
        }
        this.pinnedMeetingsById.set(meeting.id, { meeting, userScopePath });
        return {
            InstanceID: meeting.id,
            Title: meeting.subject ?? request.Title ?? null,
        };
    }

    protected override async FetchMeetingParticipants(
        _request: TranscriptMeetingRequest,
        credential: ResolvedMeetingCredential,
        _contextUser: UserInfo,
        pinnedInstance: PinnedMeetingInstance | null
    ): Promise<readonly MeetingParticipantInfo[]> {
        if (!pinnedInstance?.InstanceID) {
            return [];
        }
        const pinned = this.pinnedMeetingsById.get(pinnedInstance.InstanceID);
        if (!pinned) {
            return [];
        }
        const { meeting, userScopePath } = pinned;
        const accessToken = await this.getAccessToken(credential);

        const participants: MeetingParticipantInfo[] = [];

        const organizer = meeting.participants?.organizer;
        if (organizer) {
            const email = organizer.upn?.trim() || organizer.identity?.user?.userPrincipalName?.trim() || null;
            const externalId = organizer.identity?.user?.id ?? null;
            if (email || externalId) {
                participants.push({
                    Email: email,
                    DisplayName: organizer.identity?.user?.displayName ?? null,
                    ExternalUserID: externalId,
                    Role: 'Host',
                });
            }
        }

        for (const attendee of meeting.participants?.attendees ?? []) {
            const email = attendee.upn?.trim() || attendee.identity?.user?.userPrincipalName?.trim() || null;
            const externalId = attendee.identity?.user?.id ?? null;
            if (email || externalId) {
                participants.push({
                    Email: email,
                    DisplayName: attendee.identity?.user?.displayName ?? null,
                    ExternalUserID: externalId,
                    Role: attendee.role?.toLowerCase() === 'presenter' ? 'CoHost' : 'Attendee',
                });
            }
        }

        // Also inspect attendanceReports if available so ad-hoc attendees who joined the meeting are included.
        if (meeting.id) {
            const reportUrl = `${GRAPH_API_BASE}/${userScopePath}/onlineMeetings/${encodeURIComponent(meeting.id)}/attendanceReports?$expand=attendanceRecords`;
            const reportResp = await fetch(reportUrl, {
                method: 'GET',
                headers: {
                    Authorization: `Bearer ${accessToken}`,
                    Accept: 'application/json',
                },
                signal: AbortSignal.timeout(GRAPH_REQUEST_TIMEOUT_MS),
            });
            if (reportResp.ok) {
                const reportData = (await reportResp.json()) as GraphAttendanceReportsResponse;
                for (const report of reportData.value ?? []) {
                    for (const rec of report.attendanceRecords ?? []) {
                        const email = rec.emailAddress?.trim() || null;
                        const externalId = rec.identity?.id ?? null;
                        if (email || externalId) {
                            participants.push({
                                Email: email,
                                DisplayName: rec.identity?.displayName ?? null,
                                ExternalUserID: externalId,
                                Role: rec.role?.toLowerCase() === 'organizer' ? 'Host' : 'Attendee',
                            });
                        }
                    }
                }
            }
        }

        return this.DeduplicateParticipants(participants);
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

        const pinned = this.pinnedMeetingsById.get(pinnedInstance.InstanceID);
        if (!pinned?.meeting.id) {
            return null;
        }

        const { meeting, userScopePath } = pinned;
        const accessToken = await this.getAccessToken(credential);

        const transcriptsUrl = `${GRAPH_API_BASE}/${userScopePath}/onlineMeetings/${encodeURIComponent(meeting.id)}/transcripts`;
        const response = await fetch(transcriptsUrl, {
            method: 'GET',
            headers: {
                Authorization: `Bearer ${accessToken}`,
                Accept: 'application/json',
            },
            signal: AbortSignal.timeout(GRAPH_REQUEST_TIMEOUT_MS),
        });

        if (response.status === 404) {
            return null;
        }
        if (!response.ok) {
            const detail = await response.text();
            throw this.BuildSanitizedProviderError('Graph transcripts lookup', response.status, detail);
        }

        const data = (await response.json()) as GraphCallTranscriptsResponse;
        const transcripts = (data.value ?? []).filter((item) => Boolean(item.id));
        if (transcripts.length === 0) {
            return null;
        }

        // Pick the latest transcript by createdDateTime
        transcripts.sort((a, b) => {
            const aMs = a.createdDateTime ? Date.parse(a.createdDateTime) : 0;
            const bMs = b.createdDateTime ? Date.parse(b.createdDateTime) : 0;
            return bMs - aMs;
        });

        const selected = transcripts[0];
        const transcriptId = selected.id!;
        const canonicalContentUrl = `${GRAPH_API_BASE}/${userScopePath}/onlineMeetings/${encodeURIComponent(meeting.id)}/transcripts/${encodeURIComponent(transcriptId)}/content?$format=text/vtt`;

        let resolvedContentUrl = canonicalContentUrl;
        if (selected.transcriptContentUrl) {
            const candidate = selected.transcriptContentUrl.includes('$format=')
                ? selected.transcriptContentUrl
                : `${selected.transcriptContentUrl}${selected.transcriptContentUrl.includes('?') ? '&' : '?'}$format=text/vtt`;
            resolvedContentUrl = assertTrustedGraphUrl(candidate).toString();
        }

        const externalKey = `teams:${meeting.id}:${transcriptId}`;
        this.contentTargetsByRef.set(externalKey, {
            contentUrl: resolvedContentUrl,
            meetingId: meeting.id,
        });

        const durationMs = this.ComputeIsoDurationMs(meeting.startDateTime, meeting.endDateTime);

        return {
            SourceKey: this.SourceKey,
            MeetingProviderID: credential.Provider.ID || MEETING_PROVIDER_IDS.MICROSOFT_TEAMS,
            ExternalTranscriptKey: externalKey,
            ExternalMeetingID: meeting.id,
            Title: meeting.subject ?? request.Title ?? null,
            Format: 'vtt',
            DurationMs: durationMs,
            RecordedAtISO: selected.createdDateTime ?? selected.endDateTime ?? null,
            ProviderMetadata: {
                onlineMeetingId: meeting.id,
                transcriptId,
            },
        };
    }

    protected override async FetchTranscript(
        reference: TranscriptSourceReference,
        credential: ResolvedMeetingCredential | null,
        _contextUser: UserInfo
    ): Promise<TranscriptFetchPayload> {
        if (!credential) {
            throw new Error('TeamsTranscriptSource requires resolved credentials to fetch transcript content.');
        }

        const target = this.contentTargetsByRef.get(reference.ExternalTranscriptKey);
        if (!target) {
            throw new Error(
                `No Microsoft Teams transcript content URL is cached for '${reference.ExternalTranscriptKey}'. Call FindTranscript first.`
            );
        }

        const trustedUrl = assertTrustedGraphUrl(target.contentUrl);
        const accessToken = await this.getAccessToken(credential);
        const response = await fetch(trustedUrl.toString(), {
            method: 'GET',
            headers: {
                Authorization: `Bearer ${accessToken}`,
                Accept: 'text/vtt',
            },
            redirect: 'error',
            signal: AbortSignal.timeout(GRAPH_REQUEST_TIMEOUT_MS),
        });

        if (!response.ok) {
            const detail = await response.text();
            throw this.BuildSanitizedProviderError('Graph transcript download', response.status, detail);
        }

        const rawVtt = await response.text();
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
     * Queries Microsoft Graph `/{me|users/{userId}}/onlineMeetings/{meetingId}/recordings` and maps
     * each completed Teams recording to a downloadable {@link MeetingRecordingDescriptor}.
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

        const accessToken = await this.getAccessToken(credential);
        let meetingId: string | null = null;
        let userScopePath: string | null = null;
        let meetingStartIso: string | undefined;
        let meetingEndIso: string | undefined;

        const pinned = pinnedInstance?.InstanceID
            ? this.pinnedMeetingsById.get(pinnedInstance.InstanceID)
            : undefined;
        if (pinned?.meeting.id) {
            meetingId = pinned.meeting.id;
            userScopePath = pinned.userScopePath;
            meetingStartIso = pinned.meeting.startDateTime;
            meetingEndIso = pinned.meeting.endDateTime;
        } else {
            userScopePath = this.resolveGraphUserPath(request, credential, contextUser);
            if (!userScopePath) {
                return [];
            }
            const meeting = await this.resolveOnlineMeeting(request, userScopePath, accessToken);
            if (!meeting?.id) {
                return [];
            }
            meetingId = meeting.id;
            meetingStartIso = meeting.startDateTime;
            meetingEndIso = meeting.endDateTime;
        }

        const recordingsUrl = `${GRAPH_API_BASE}/${userScopePath}/onlineMeetings/${encodeURIComponent(meetingId)}/recordings`;
        const response = await fetch(recordingsUrl, {
            method: 'GET',
            headers: {
                Authorization: `Bearer ${accessToken}`,
                Accept: 'application/json',
            },
            signal: AbortSignal.timeout(GRAPH_REQUEST_TIMEOUT_MS),
        });

        if (response.status === 404) {
            return [];
        }
        if (!response.ok) {
            const detail = await response.text();
            throw this.BuildSanitizedProviderError('Graph recordings lookup', response.status, detail);
        }

        const data = (await response.json()) as GraphCallRecordingsResponse;
        const recordings = (data.value ?? []).filter((item) => Boolean(item.id));
        const descriptors: MeetingRecordingDescriptor[] = [];

        for (const rec of recordings) {
            const recordingId = rec.id!.trim();
            const canonicalUrl = `${GRAPH_API_BASE}/${userScopePath}/onlineMeetings/${encodeURIComponent(meetingId)}/recordings/${encodeURIComponent(recordingId)}/content`;
            const downloadUrl = rec.recordingContentUrl?.trim() || canonicalUrl;
            const startIso = rec.createdDateTime ?? meetingStartIso;
            const endIso = rec.endDateTime ?? meetingEndIso;
            const durationMs = this.ComputeIsoDurationMs(startIso, endIso);

            descriptors.push({
                ProviderRecordingID: recordingId,
                MediaKind: 'video',
                RecordingType: 'teams_recording',
                FileExtension: 'mp4',
                MimeType: 'video/mp4',
                DownloadUrl: downloadUrl,
                RecordingStart: startIso,
                RecordingEnd: endIso,
                DurationMs: durationMs ?? undefined,
                ProviderMetadata: {
                    onlineMeetingId: meetingId,
                    recordingId,
                },
            });
        }

        return descriptors;
    }

    /**
     * Downloads a Microsoft Teams recording via Graph `/recordings/{recordingId}/content` (or its
     * verified SharePoint/OneDrive/svc.ms redirect) without leaking Graph Bearer tokens to redirect hosts.
     */
    public override async DownloadRecordingContent(
        descriptor: MeetingRecordingDescriptor,
        credential: ResolvedMeetingCredential | null,
        _contextUser: UserInfo,
        maxBytes?: number
    ): Promise<DownloadedRecordingContent> {
        if (!credential) {
            throw new Error('TeamsTranscriptSource requires resolved credentials to download recordings.');
        }

        const accessToken = await this.getAccessToken(credential);
        return DownloadBoundedRecording({
            DownloadUrl: descriptor.DownloadUrl,
            AccessToken: accessToken,
            Policy: TEAMS_RECORDING_HOST_POLICY,
            FallbackMimeType: descriptor.MimeType,
            MaxBytes: maxBytes,
            BuildError: (actionLabel, status, detail) =>
                this.BuildSanitizedProviderError(actionLabel, status, detail),
        });
    }

    private resolveGraphUserPath(
        request: TranscriptMeetingRequest,
        credential: ResolvedMeetingCredential,
        contextUser: UserInfo
    ): string | null {
        if (credential.Mode === 'UserOAuth') {
            return 'me';
        }
        const organizer = request.OrganizerEmail?.trim() || contextUser.Email?.trim() || '';
        if (!organizer) {
            return null;
        }
        // F22: Reject path traversal segments ('.', '..', slashes, query/fragment chars) in Graph user scope.
        const isSafeUserIdentifier =
            IsValidUUID(organizer) || /^[^\s@/\\?#]+@[^\s@/\\?#]+$/.test(organizer);
        if (!isSafeUserIdentifier) {
            throw new Error('Invalid OrganizerEmail identifier for Microsoft Graph user lookup.');
        }
        return `users/${encodeURIComponent(organizer)}`;
    }

    private async resolveOnlineMeeting(
        request: TranscriptMeetingRequest,
        userScopePath: string,
        accessToken: string
    ): Promise<GraphOnlineMeeting | null> {
        const directId = request.ExternalMeetingID?.trim();
        if (directId) {
            const url = `${GRAPH_API_BASE}/${userScopePath}/onlineMeetings/${encodeURIComponent(directId)}`;
            const resp = await fetch(url, {
                method: 'GET',
                headers: {
                    Authorization: `Bearer ${accessToken}`,
                    Accept: 'application/json',
                },
                signal: AbortSignal.timeout(GRAPH_REQUEST_TIMEOUT_MS),
            });
            if (resp.status === 404) {
                return null;
            }
            if (!resp.ok) {
                const detail = await resp.text();
                throw this.BuildSanitizedProviderError('Graph onlineMeeting lookup', resp.status, detail);
            }
            return (await resp.json()) as GraphOnlineMeeting;
        }

        const joinUrl = request.JoinUrl?.trim();
        if (!joinUrl) {
            return null;
        }

        const filterValue = `JoinWebUrl eq '${escapeODataStringLiteral(joinUrl)}'`;
        const query = new URLSearchParams({ $filter: filterValue });
        const url = `${GRAPH_API_BASE}/${userScopePath}/onlineMeetings?${query.toString()}`;
        const resp = await fetch(url, {
            method: 'GET',
            headers: {
                Authorization: `Bearer ${accessToken}`,
                Accept: 'application/json',
            },
            signal: AbortSignal.timeout(GRAPH_REQUEST_TIMEOUT_MS),
        });

        if (resp.status === 404) {
            return null;
        }
        if (!resp.ok) {
            const detail = await resp.text();
            throw this.BuildSanitizedProviderError('Graph onlineMeetings filter', resp.status, detail);
        }

        const list = (await resp.json()) as GraphOnlineMeetingsListResponse;
        return list.value?.[0] ?? null;
    }

    private async getAccessToken(credential: ResolvedMeetingCredential): Promise<string> {
        if (credential.Mode === 'UserOAuth') {
            const token = credential.UserAccessToken?.trim();
            if (!token) {
                throw new Error('Per-user Microsoft 365 OAuth connection does not contain a valid access token.');
            }
            return token;
        }

        const values = credential.OrgCredentialValues;
        const tenantId = this.ReadOrgCredentialValue(values, 'tenant_id', 'tenantId');
        const clientId = this.ReadOrgCredentialValue(values, 'client_id', 'clientId');
        const clientSecret = this.ReadOrgCredentialValue(values, 'client_secret', 'clientSecret');

        if (!tenantId || !clientId || !clientSecret) {
            throw new Error(
                'Microsoft Teams Graph application credential is missing required fields (tenant_id, client_id, client_secret).'
            );
        }

        const cacheKey = `${tenantId}:${clientId}`;
        const cached = teamsAppTokenCache.get(cacheKey);
        if (cached && cached.expiresAtMs > Date.now()) {
            return cached.accessToken;
        }

        const tokenUrl = `https://login.microsoftonline.com/${encodeURIComponent(tenantId)}/oauth2/v2.0/token`;
        const body = new URLSearchParams({
            grant_type: 'client_credentials',
            client_id: clientId,
            client_secret: clientSecret,
            scope: 'https://graph.microsoft.com/.default',
        });

        const response = await fetch(tokenUrl, {
            method: 'POST',
            headers: {
                'Content-Type': 'application/x-www-form-urlencoded',
            },
            body: body.toString(),
            signal: AbortSignal.timeout(GRAPH_REQUEST_TIMEOUT_MS),
        });

        if (!response.ok) {
            const detail = await response.text();
            throw this.BuildSanitizedProviderError('Graph OAuth token request', response.status, detail);
        }

        const data = (await response.json()) as AzureTokenResponse;
        if (!data.access_token) {
            throw new Error('Microsoft Graph OAuth token response did not include access_token.');
        }

        const ttlMs = Math.max(0, (Number(data.expires_in) || 3600) * 1000 - GRAPH_TOKEN_SAFETY_MARGIN_MS);
        teamsAppTokenCache.set(cacheKey, {
            accessToken: data.access_token,
            expiresAtMs: Date.now() + ttlMs,
        });
        return data.access_token;
    }
}
