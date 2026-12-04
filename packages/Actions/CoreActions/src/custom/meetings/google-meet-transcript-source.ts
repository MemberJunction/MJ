import { createSign } from 'crypto';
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
import {
    ParseGoogleMeetTranscriptEntries,
    type GoogleMeetTranscriptEntryInput,
} from './transcript-parsing';

const GOOGLE_MEET_API_BASE = 'https://meet.googleapis.com/v2';
const GOOGLE_OAUTH_TOKEN_URL = 'https://oauth2.googleapis.com/token';
const GOOGLE_USERINFO_URL = 'https://www.googleapis.com/oauth2/v3/userinfo';
const GOOGLE_MEET_READONLY_SCOPE = 'https://www.googleapis.com/auth/meetings.space.readonly';
const GOOGLE_USERINFO_EMAIL_SCOPE = 'https://www.googleapis.com/auth/userinfo.email';
const GOOGLE_REQUEST_TIMEOUT_MS = 15000;
const GOOGLE_TOKEN_SAFETY_MARGIN_MS = 60000;
const GOOGLE_ERROR_DETAIL_MAX_CHARS = 500;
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
    return Buffer.from(input)
        .toString('base64')
        .replace(/\+/g, '-')
        .replace(/\//g, '_')
        .replace(/=+$/g, '');
}

/**
 * Signs an RS256 Google Service Account JWT assertion for Domain-Wide Delegation using
 * Node's built-in `crypto.createSign('RSA-SHA256')` with zero external dependencies.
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
    const signer = createSign('RSA-SHA256');
    signer.update(signingInput);
    signer.end();
    const signature = base64UrlEncode(signer.sign(normalizedPem));
    return `${signingInput}.${signature}`;
}

function normalizeResourcePath(resourceName: string, expectedPrefix: string): string {
    const trimmed = resourceName.trim().replace(/^\/+/, '');
    if (!trimmed.startsWith(expectedPrefix) || trimmed.includes('..')) {
        throw new Error(`Invalid Google Meet resource name '${resourceName}'.`);
    }
    return trimmed;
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
        const accessToken = await this.getAccessToken(credential, request, contextUser);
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
        const accessToken = await this.getAccessToken(credential, request, contextUser);
        const rawParticipants = await this.listParticipants(recordPath, accessToken);
        if (rawParticipants.length === 0) {
            return [];
        }

        // Google Meet v2 participants expose `signedinUser.user = "users/<googleSub>"` rather than
        // raw email addresses. Under OrgCredential DWD, verify the calling user's own Google `sub`
        // via Google's userinfo endpoint so we match cryptographically on `users/<sub>` (never displayName).
        let verifiedCallerSub: string | null = null;
        let verifiedCallerEmail: string | null = null;
        if (credential.Mode === 'OrgCredential' && contextUser.Email?.trim()) {
            const callerToken = await this.getDwdTokenForSubject(
                credential,
                contextUser.Email.trim(),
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
        return result;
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
        const accessToken = await this.getAccessToken(credential, request, contextUser);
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
            throw new Error(
                `Google Meet transcripts lookup failed (${response.status}): ${detail.slice(0, GOOGLE_ERROR_DETAIL_MAX_CHARS)}`
            );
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

        let durationMs: number | null = null;
        const startIso = readyTranscript.startTime ?? conferenceRecord?.startTime;
        const endIso = readyTranscript.endTime ?? conferenceRecord?.endTime;
        if (startIso && endIso) {
            const delta = Date.parse(endIso) - Date.parse(startIso);
            if (Number.isFinite(delta) && delta > 0) {
                durationMs = delta;
            }
        }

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

        const accessToken = await this.getAccessToken(
            credential,
            { ExternalMeetingID: target.conferenceRecordName },
            contextUser
        );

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
                throw new Error(
                    `Google Meet transcript entries fetch failed (${response.status}): ${detail.slice(0, GOOGLE_ERROR_DETAIL_MAX_CHARS)}`
                );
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
                throw new Error(
                    `Google Meet conferenceRecord lookup failed (${resp.status}): ${detail.slice(0, GOOGLE_ERROR_DETAIL_MAX_CHARS)}`
                );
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
            throw new Error(
                `Google Meet conferenceRecords list failed (${resp.status}): ${detail.slice(0, GOOGLE_ERROR_DETAIL_MAX_CHARS)}`
            );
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

    private async getAccessToken(
        credential: ResolvedMeetingCredential,
        request: TranscriptMeetingRequest,
        contextUser: UserInfo
    ): Promise<string> {
        if (credential.Mode === 'UserOAuth') {
            const token = credential.UserAccessToken?.trim();
            if (!token) {
                throw new Error('Per-user Google OAuth connection does not contain a valid access token.');
            }
            return token;
        }

        const values = credential.OrgCredentialValues ?? {};
        const subjectEmail = (
            request.OrganizerEmail ??
            values.delegated_subject_email ??
            values.delegatedSubjectEmail ??
            contextUser.Email ??
            ''
        ).trim();

        if (!subjectEmail) {
            throw new Error(
                'Google Workspace Domain-Wide Delegation requires a delegated subject email (OrganizerEmail, credential delegated_subject_email, or caller email).'
            );
        }

        return this.getDwdTokenForSubject(credential, subjectEmail, GOOGLE_MEET_READONLY_SCOPE);
    }

    private async getDwdTokenForSubject(
        credential: ResolvedMeetingCredential,
        subjectEmail: string,
        scope: string
    ): Promise<string> {
        const values = credential.OrgCredentialValues ?? {};
        const serviceAccountEmail = (
            values.service_account_email ??
            values.client_email ??
            values.serviceAccountEmail ??
            ''
        ).trim();
        const privateKeyPem = (values.private_key ?? values.privateKey ?? '').trim();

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
            throw new Error(
                `Google Workspace DWD token exchange failed (${response.status}): ${detail.slice(0, GOOGLE_ERROR_DETAIL_MAX_CHARS)}`
            );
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
