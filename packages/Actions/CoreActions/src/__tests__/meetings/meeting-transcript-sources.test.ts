import { createVerify, generateKeyPairSync } from 'crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
    BaseEntity,
    RunView,
    type IMetadataProvider,
    type RunViewResult,
    type UserInfo,
} from '@memberjunction/core';
import {
    MEETING_PROVIDER_IDS,
    type MJActionEntity,
    type MJMeetingProviderEntity,
    type MJTranscriptEntity,
    type MJUserConnectedAccountEntity,
    type MJUserConnectedAccountTokenEntity,
} from '@memberjunction/core-entities';
import { CredentialEngine } from '@memberjunction/credentials';
import { UserCache } from '@memberjunction/generic-database-provider';
import { MJGlobal } from '@memberjunction/global';
import { FileStorageEngine } from '@memberjunction/storage';
import {
    AttachedFileTranscriptSource,
    BaseTranscriptSource,
    ClearGoogleMeetTranscriptTokenCache,
    ClearTeamsTranscriptTokenCache,
    ClearZoomTranscriptTokenCache,
    CreateGoogleServiceAccountJwt,
    DefaultMeetingCredentialResolver,
    DefaultTranscriptPersistenceStore,
    EncodeZoomMeetingUuid,
    ExtractGoogleMeetCodeFromUrl,
    ExtractZoomMeetingIdFromUrl,
    GoogleMeetTranscriptSource,
    MapJoinUrlPlatformToMeetingProviderID,
    ResolveMeetingProviderIDFromJoinUrl,
    RunHostOwnedScheduledTranscriptFetch,
    TeamsTranscriptSource,
    TranscriptAuthorizationError,
    ZoomTranscriptSource,
    ExtractDecisionsFromText,
    NormalizeTranscriptText,
    ParseGoogleMeetTranscriptEntries,
    ParseSrtTranscript,
    ParseWebVttTranscript,
    type ExistingTranscriptLookupResult,
    type IMeetingCredentialResolver,
    type ITranscriptPersistenceStore,
    type MeetingParticipantInfo,
    type PersistTranscriptInput,
    type PersistedTranscriptRecord,
    type TranscriptFetchPayload,
    type TranscriptSourceReference,
} from '@memberjunction/meeting-providers';
import { GetMeetingTranscriptAction } from '../../custom/meetings';

function makeUser(id: string, email: string, name: string): UserInfo {
    return {
        ID: id,
        Email: email,
        Name: name,
    } as UserInfo;
}

function makeProvider(overrides: Partial<MJMeetingProviderEntity>): MJMeetingProviderEntity {
    return {
        ID: MEETING_PROVIDER_IDS.ZOOM,
        Code: 'Zoom',
        Name: 'Zoom',
        ConnectedAccountProvider: 'Zoom',
        OrgCredentialID: 'ORG-CRED-0001',
        TranscriptDriverClass: 'ZoomTranscriptSource',
        SupportsTranscriptReadyNotification: true,
        IsActive: true,
        ...overrides,
    } as MJMeetingProviderEntity;
}

class InMemoryTranscriptStore implements ITranscriptPersistenceStore {
    public readonly RecordsByKey = new Map<string, {
        TranscriptID: string;
        TranscriptionRunID: string | null;
        OwnerUserID: string;
        Status: MJTranscriptEntity['Status'];
        RunNumber: number;
        SharedWithUserIDs: Set<string>;
        Input: PersistTranscriptInput;
    }>();
    public PersistCalls = 0;

    public async FindExistingByExternalKey(
        meetingProviderId: string | null,
        externalTranscriptKey: string,
        contextUser: UserInfo
    ): Promise<ExistingTranscriptLookupResult | null> {
        const entry = this.RecordsByKey.get(`${meetingProviderId ?? 'null'}|${externalTranscriptKey}`);
        if (!entry) {
            return null;
        }
        const canRead =
            entry.OwnerUserID.toLowerCase() === contextUser.ID.toLowerCase() ||
            entry.SharedWithUserIDs.has(contextUser.ID.toLowerCase());
        if (!canRead || entry.Status !== 'Ready' || !entry.TranscriptionRunID) {
            return {
                TranscriptID: entry.TranscriptID,
                TranscriptionRunID: entry.TranscriptionRunID,
                OwnerUserID: entry.OwnerUserID,
                Status: entry.Status,
                CanCallerRead: canRead,
                SegmentCount: 0,
                WordCount: 0,
                DurationMs: null,
                Speakers: [],
                PlainText: '',
            };
        }
        return {
            TranscriptID: entry.TranscriptID,
            TranscriptionRunID: entry.TranscriptionRunID,
            OwnerUserID: entry.OwnerUserID,
            Status: entry.Status,
            CanCallerRead: true,
            SegmentCount: entry.Input.Parsed.Segments.length,
            WordCount: entry.Input.Parsed.WordCount,
            DurationMs: entry.Input.DurationMs,
            Speakers: entry.Input.Parsed.Speakers,
            PlainText: entry.Input.Parsed.PlainText,
        };
    }

    public async PersistTranscript(input: PersistTranscriptInput): Promise<PersistedTranscriptRecord> {
        this.PersistCalls += 1;
        if (input.ExistingFailedTranscriptID) {
            for (const [key, entry] of this.RecordsByKey.entries()) {
                if (entry.TranscriptID === input.ExistingFailedTranscriptID) {
                    const nextRun = entry.RunNumber + 1;
                    const newRunId = `RUN-${entry.TranscriptID}-${nextRun}`;
                    this.RecordsByKey.set(key, {
                        ...entry,
                        Status: 'Ready',
                        RunNumber: nextRun,
                        TranscriptionRunID: newRunId,
                        Input: input,
                    });
                    return {
                        TranscriptID: entry.TranscriptID,
                        TranscriptionRunID: newRunId,
                        SegmentCount: input.Parsed.Segments.length,
                        WordCount: input.Parsed.WordCount,
                        DurationMs: input.DurationMs ?? input.Parsed.DurationMs,
                    };
                }
            }
        }
        const transcriptId = `TR-${this.PersistCalls}`;
        const runId = `RUN-${this.PersistCalls}`;
        if (input.ExternalTranscriptKey) {
            const composite = `${input.MeetingProviderID ?? 'null'}|${input.ExternalTranscriptKey}`;
            if (this.RecordsByKey.has(composite)) {
                throw new Error(`UNIQUE constraint violation on ${composite}`);
            }
            this.RecordsByKey.set(composite, {
                TranscriptID: transcriptId,
                TranscriptionRunID: runId,
                OwnerUserID: input.OwnerUserID,
                Status: 'Ready',
                RunNumber: 1,
                SharedWithUserIDs: new Set<string>(),
                Input: input,
            });
        }
        return {
            TranscriptID: transcriptId,
            TranscriptionRunID: runId,
            SegmentCount: input.Parsed.Segments.length,
            WordCount: input.Parsed.WordCount,
            DurationMs: input.DurationMs ?? input.Parsed.DurationMs,
        };
    }
}

class StubTranscriptSource extends BaseTranscriptSource {
    public Participants: MeetingParticipantInfo[] = [];
    public FindResponses: Array<TranscriptSourceReference | null> = [];
    public FindCalls = 0;
    public FetchCalls = 0;
    public ParticipantsCalls = 0;

    public override get SourceKey(): string {
        return 'StubTranscriptSource';
    }

    public override get ProviderDisplayName(): string {
        return 'Stub Platform';
    }

    protected override async FetchMeetingParticipants(): Promise<readonly MeetingParticipantInfo[]> {
        this.ParticipantsCalls += 1;
        return this.Participants;
    }

    protected override async FindTranscript(): Promise<TranscriptSourceReference | null> {
        const idx = this.FindCalls;
        this.FindCalls += 1;
        return this.FindResponses[Math.min(idx, this.FindResponses.length - 1)] ?? null;
    }

    protected override async FetchTranscript(
        reference: TranscriptSourceReference
    ): Promise<TranscriptFetchPayload> {
        this.FetchCalls += 1;
        return {
            Reference: reference,
            Parsed: ParseWebVttTranscript(
                'WEBVTT\n\n00:00:01.000 --> 00:00:04.500\n<v Alice>Let us ship the release.\n'
            ),
            ContentType: 'text/vtt',
        };
    }
}

describe('Transcript Parsing & Join URL Classification', () => {
    it('parses WebVTT cues with millisecond timestamps, voice tags, and speaker merges', () => {
        const vtt = [
            'WEBVTT',
            '',
            'NOTE Generated by Zoom',
            '',
            '1',
            '00:00:01.250 --> 00:00:04.500',
            '<v Alice Smith>Welcome everyone.',
            '',
            '2',
            '00:00:05.000 --> 00:00:08.750',
            '<v Alice Smith>DECISION: Ship v6.3 on Friday.',
            '',
            '3',
            '00:01:02.100 --> 00:01:05.900',
            'Bob Jones: Sounds great!',
        ].join('\n');

        const parsed = ParseWebVttTranscript(vtt);
        expect(parsed.Format).toBe('vtt');
        expect(parsed.Speakers).toEqual(['Alice Smith', 'Bob Jones']);
        expect(parsed.Segments).toHaveLength(3);
        expect(parsed.Segments[0]).toMatchObject({
            Sequence: 0,
            StartMs: 1250,
            EndMs: 4500,
            Speaker: 'Alice Smith',
            SpeakerKey: 'SPEAKER_1',
            Text: 'Welcome everyone.',
        });
        expect(parsed.Segments[2]).toMatchObject({
            Sequence: 2,
            StartMs: 62100,
            EndMs: 65900,
            Speaker: 'Bob Jones',
            SpeakerKey: 'SPEAKER_2',
        });
        expect(parsed.DurationMs).toBe(65900);
        expect(parsed.Turns).toHaveLength(2);
        expect(ExtractDecisionsFromText(parsed.PlainText)).toEqual(['Ship v6.3 on Friday.']);
    });

    it('parses SRT timestamps and Google Meet REST API v2 entries', () => {
        const srt = [
            '1',
            '00:00:02,000 --> 00:00:05,500',
            'Carol: Reviewing roadmap.',
            '',
            '2',
            '00:00:06,000 --> 00:00:09,000',
            'Dave: Agreed on Q3 targets.',
        ].join('\n');

        const srtParsed = ParseSrtTranscript(srt);
        expect(srtParsed.Format).toBe('srt');
        expect(srtParsed.Segments[0].StartMs).toBe(2000);
        expect(srtParsed.Segments[0].EndMs).toBe(5500);
        expect(srtParsed.DurationMs).toBe(9000);

        const names = new Map<string, string>([
            ['conferenceRecords/abc/participants/p1', 'Elena Vance'],
            ['conferenceRecords/abc/participants/p2', 'Marcus Reid'],
        ]);
        const meetParsed = ParseGoogleMeetTranscriptEntries(
            [
                {
                    participant: 'conferenceRecords/abc/participants/p1',
                    text: 'Hello team',
                    startTime: '2026-12-04T15:00:00.000Z',
                    endTime: '2026-12-04T15:00:03.500Z',
                },
                {
                    participant: 'conferenceRecords/abc/participants/p2',
                    text: 'Ready to begin',
                    startTime: '2026-12-04T15:00:05.000Z',
                    endTime: '2026-12-04T15:00:08.000Z',
                },
            ],
            names
        );

        expect(meetParsed.Speakers).toEqual(['Elena Vance', 'Marcus Reid']);
        expect(meetParsed.Segments[0]).toMatchObject({ StartMs: 0, EndMs: 3500, Speaker: 'Elena Vance' });
        expect(meetParsed.Segments[1]).toMatchObject({ StartMs: 5000, EndMs: 8000, Speaker: 'Marcus Reid' });
        expect(meetParsed.DurationMs).toBe(8000);

        const autoJson = NormalizeTranscriptText(
            JSON.stringify({ segments: [{ speaker: 'Sam', text: 'Confirmed', startMs: 100, endMs: 900 }] })
        );
        expect(autoJson.Segments[0]).toMatchObject({ Speaker: 'Sam', StartMs: 100, EndMs: 900 });
    });

    it('reuses ClassifyJoinUrl safely and rejects deceptive spoof hosts', () => {
        expect(ResolveMeetingProviderIDFromJoinUrl('https://us02web.zoom.us/j/81234567890?pwd=xyz')).toBe(
            MEETING_PROVIDER_IDS.ZOOM
        );
        expect(ResolveMeetingProviderIDFromJoinUrl('https://teams.microsoft.com/l/meetup-join/abc')).toBe(
            MEETING_PROVIDER_IDS.MICROSOFT_TEAMS
        );
        expect(ResolveMeetingProviderIDFromJoinUrl('https://meet.google.com/abc-defg-hij')).toBe(
            MEETING_PROVIDER_IDS.GOOGLE_MEET
        );
        // Spoofed / deceptive domains must NEVER match
        expect(ResolveMeetingProviderIDFromJoinUrl('https://zoom.us.attacker.example/j/81234567890')).toBeNull();
        expect(ResolveMeetingProviderIDFromJoinUrl('https://evil.example/meet.google.com/abc-defg-hij')).toBeNull();
        expect(MapJoinUrlPlatformToMeetingProviderID('Slack')).toBeNull();

        expect(ExtractZoomMeetingIdFromUrl('https://us06web.zoom.us/j/98765432101?pwd=abc')).toBe('98765432101');
        expect(ExtractZoomMeetingIdFromUrl('https://zoom.us.evil.com/j/98765432101')).toBeNull();
        expect(ExtractGoogleMeetCodeFromUrl('https://meet.google.com/abc-defg-hij?authuser=0')).toBe('abc-defg-hij');
        expect(ExtractGoogleMeetCodeFromUrl('https://meet.google.com.evil.com/abc-defg-hij')).toBeNull();
    });
});

describe('BaseTranscriptSource Security, Retry, and Idempotency', () => {
    const alice = makeUser('11111111-1111-1111-1111-111111111111', 'alice@corp.example', 'Alice');
    const bob = makeUser('22222222-2222-2222-2222-222222222222', 'bob@corp.example', 'Bob');
    const eve = makeUser('33333333-3333-3333-3333-333333333333', 'eve@corp.example', 'Eve');
    const provider = makeProvider({});

    it('NEGATIVE: blocks non-attendee under OrgCredential BEFORE FindTranscript, FetchTranscript, or persistence', async () => {
        const source = new StubTranscriptSource();
        source.Participants = [
            { Email: 'alice@corp.example', Role: 'Host' },
            { Email: 'bob@corp.example', Role: 'Attendee' },
        ];
        source.FindResponses = [
            {
                SourceKey: 'StubTranscriptSource',
                MeetingProviderID: provider.ID,
                ExternalTranscriptKey: 'stub:meeting-42',
            },
        ];

        const store = new InMemoryTranscriptStore();
        const orgResolver: IMeetingCredentialResolver = {
            ResolveForProvider: async () => ({
                Mode: 'OrgCredential',
                Provider: provider,
                OrgCredentialValues: { client_id: 'cid', client_secret: 'sec' },
            }),
        };

        await expect(
            source.RetrieveAndPersist({ ExternalMeetingID: '42' }, provider, eve, {
                CredentialResolver: orgResolver,
                PersistenceStore: store,
            })
        ).rejects.toThrow(TranscriptAuthorizationError);

        expect(source.ParticipantsCalls).toBe(1);
        expect(source.FindCalls).toBe(0);
        expect(source.FetchCalls).toBe(0);
        expect(store.PersistCalls).toBe(0);
    });

    it('NEGATIVE: fails closed under OrgCredential when platform returns empty participant list', async () => {
        const source = new StubTranscriptSource();
        source.Participants = [];
        const store = new InMemoryTranscriptStore();
        const orgResolver: IMeetingCredentialResolver = {
            ResolveForProvider: async () => ({
                Mode: 'OrgCredential',
                Provider: provider,
                OrgCredentialValues: { client_id: 'cid' },
            }),
        };

        await expect(
            source.RetrieveAndPersist({ ExternalMeetingID: '42' }, provider, alice, {
                CredentialResolver: orgResolver,
                PersistenceStore: store,
            })
        ).rejects.toThrow(TranscriptAuthorizationError);
        expect(source.FindCalls).toBe(0);
        expect(store.PersistCalls).toBe(0);
    });

    it('authorizes verified host/attendee under OrgCredential and deduplicates idempotently while isolating private copies across users', async () => {
        const source = new StubTranscriptSource();
        source.Participants = [
            { Email: 'ALICE@corp.example', Role: 'Host' },
            { Email: 'bob@corp.example', Role: 'Attendee' },
        ];
        source.FindResponses = [
            {
                SourceKey: 'StubTranscriptSource',
                MeetingProviderID: provider.ID,
                ExternalTranscriptKey: 'stub:meeting-99',
                Title: 'Weekly Staff Sync',
            },
        ];

        const store = new InMemoryTranscriptStore();
        const orgResolver: IMeetingCredentialResolver = {
            ResolveForProvider: async () => ({
                Mode: 'OrgCredential',
                Provider: provider,
                OrgCredentialValues: { client_id: 'cid' },
            }),
        };

        // 1. Alice retrieves first -> persisted
        const first = await source.RetrieveAndPersist({ ExternalMeetingID: '99' }, provider, alice, {
            CredentialResolver: orgResolver,
            PersistenceStore: store,
        });
        expect(first.Status).toBe('Ready');
        expect(first.Deduplicated).toBe(false);
        expect(first.CredentialMode).toBe('OrgCredential');
        expect(first.TranscriptID).toBe('TR-1');
        expect(source.FetchCalls).toBe(1);
        expect(store.PersistCalls).toBe(1);

        // 2. Alice retries -> idempotent hit, zero extra FetchTranscript / PersistTranscript
        const second = await source.RetrieveAndPersist({ ExternalMeetingID: '99' }, provider, alice, {
            CredentialResolver: orgResolver,
            PersistenceStore: store,
        });
        expect(second.Status).toBe('Ready');
        expect(second.Deduplicated).toBe(true);
        expect(second.TranscriptID).toBe('TR-1');
        expect(source.FetchCalls).toBe(1);
        expect(store.PersistCalls).toBe(1);

        // 3. Bob (another verified attendee) retrieves while Alice's copy is Private -> NEVER sees Alice's TR-1
        const bobFirst = await source.RetrieveAndPersist({ ExternalMeetingID: '99' }, provider, bob, {
            CredentialResolver: orgResolver,
            PersistenceStore: store,
        });
        expect(bobFirst.Status).toBe('Ready');
        expect(bobFirst.Deduplicated).toBe(false);
        expect(bobFirst.TranscriptID).toBe('TR-2');
        expect(bobFirst.TranscriptID).not.toBe(first.TranscriptID);
        expect(bobFirst.ExternalTranscriptKey).toContain('#owner:');

        // 4. Bob retries -> deduplicates cleanly on his own owner-scoped copy
        const bobSecond = await source.RetrieveAndPersist({ ExternalMeetingID: '99' }, provider, bob, {
            CredentialResolver: orgResolver,
            PersistenceStore: store,
        });
        expect(bobSecond.Status).toBe('Ready');
        expect(bobSecond.Deduplicated).toBe(true);
        expect(bobSecond.TranscriptID).toBe('TR-2');
    });

    it('retries with capped exponential backoff and succeeds once ready', async () => {
        const source = new StubTranscriptSource();
        source.FindResponses = [
            null,
            null,
            {
                SourceKey: 'StubTranscriptSource',
                MeetingProviderID: provider.ID,
                ExternalTranscriptKey: 'stub:retry-1',
            },
        ];

        const sleeps: number[] = [];
        const userResolver: IMeetingCredentialResolver = {
            ResolveForProvider: async () => ({
                Mode: 'UserOAuth',
                Provider: provider,
                UserAccessToken: 'user-token-xyz',
            }),
        };

        const result = await source.RetrieveAndPersist({ ExternalMeetingID: 'retry-1' }, provider, alice, {
            CredentialResolver: userResolver,
            PersistenceStore: new InMemoryTranscriptStore(),
            Retry: {
                MaxAttempts: 99, // must be hard-capped at 5
                InitialDelayMs: 500,
                MaxDelayMs: 1200,
                BackoffMultiplier: 2,
                Sleep: async (ms) => {
                    sleeps.push(ms);
                },
            },
        });

        expect(result.Status).toBe('Ready');
        expect(result.Attempts).toBe(3);
        expect(result.CredentialMode).toBe('UserOAuth');
        expect(source.ParticipantsCalls).toBe(0); // UserOAuth relies on the user's own platform token scope
        expect(sleeps).toEqual([500, 1000]);

        // Verify hard cap of 5 attempts when never ready
        const neverReady = new StubTranscriptSource();
        neverReady.FindResponses = [null];
        const capSleeps: number[] = [];
        const notReady = await neverReady.RetrieveAndPersist({ ExternalMeetingID: 'never' }, provider, alice, {
            CredentialResolver: userResolver,
            PersistenceStore: new InMemoryTranscriptStore(),
            Retry: {
                MaxAttempts: 50,
                InitialDelayMs: 100,
                MaxDelayMs: 300,
                BackoffMultiplier: 2,
                Sleep: async (ms) => {
                    capSleeps.push(ms);
                },
            },
        });
        expect(notReady.Status).toBe('NotReady');
        expect(notReady.Attempts).toBe(5);
        expect(capSleeps).toEqual([100, 200, 300, 300]);
    });

    it('ADV-1: does NOT return Processing/Failed rows as Ready, and resumes Failed rows cleanly with RunNumber + 1', async () => {
        const source = new StubTranscriptSource();
        source.FindResponses = [
            {
                SourceKey: 'StubTranscriptSource',
                MeetingProviderID: provider.ID,
                ExternalTranscriptKey: 'stub:adv1-key',
                Title: 'Retry Recovery Meeting',
            },
        ];
        const userResolver: IMeetingCredentialResolver = {
            ResolveForProvider: async () => ({
                Mode: 'UserOAuth',
                Provider: provider,
                UserAccessToken: 'user-token-xyz',
            }),
        };

        // 1. Live Processing row must return NotReady (NEVER Ready with 0/partial segments)
        const processingStore = new InMemoryTranscriptStore();
        processingStore.RecordsByKey.set(`${provider.ID}|stub:adv1-key`, {
            TranscriptID: 'TR-IN-FLIGHT',
            TranscriptionRunID: null,
            OwnerUserID: alice.ID,
            Status: 'Processing',
            RunNumber: 1,
            SharedWithUserIDs: new Set<string>(),
            Input: {
                Title: 'Retry Recovery Meeting',
                SourceKind: 'ExternalImport',
                OwnerUserID: alice.ID,
                MeetingProviderID: provider.ID,
                ExternalTranscriptKey: 'stub:adv1-key',
                HostEntityID: null,
                HostRecordID: null,
                LanguageCode: null,
                ProviderName: 'Stub Platform',
                Parsed: ParseWebVttTranscript(''),
                DurationMs: null,
                Metadata: {},
            },
        });

        const inFlightRes = await source.RetrieveAndPersist({ ExternalMeetingID: 'adv1' }, provider, alice, {
            CredentialResolver: userResolver,
            PersistenceStore: processingStore,
            Retry: { MaxAttempts: 1 },
        });
        expect(inFlightRes.Status).toBe('NotReady');
        expect(inFlightRes.TranscriptID).toBe('TR-IN-FLIGHT');
        expect(inFlightRes.Deduplicated).toBe(false);
        expect(source.FetchCalls).toBe(0);

        // 2. Failed row must NOT be returned as Ready and MUST resume non-destructively with RunNumber + 1
        processingStore.RecordsByKey.set(`${provider.ID}|stub:adv1-key`, {
            ...processingStore.RecordsByKey.get(`${provider.ID}|stub:adv1-key`)!,
            Status: 'Failed',
            TranscriptID: 'TR-FAILED-1',
        });

        const recovered = await source.RetrieveAndPersist({ ExternalMeetingID: 'adv1' }, provider, alice, {
            CredentialResolver: userResolver,
            PersistenceStore: processingStore,
            Retry: { MaxAttempts: 1 },
        });
        expect(recovered.Status).toBe('Ready');
        expect(recovered.Deduplicated).toBe(false);
        expect(recovered.TranscriptID).toBe('TR-FAILED-1');
        expect(recovered.TranscriptionRunID).toBe('RUN-TR-FAILED-1-2');
        expect(recovered.SegmentCount).toBe(1);
        expect(source.FetchCalls).toBe(1);

        // 3. Subsequent call after recovery hits idempotent Ready dedup
        const afterRecovery = await source.RetrieveAndPersist({ ExternalMeetingID: 'adv1' }, provider, alice, {
            CredentialResolver: userResolver,
            PersistenceStore: processingStore,
            Retry: { MaxAttempts: 1 },
        });
        expect(afterRecovery.Status).toBe('Ready');
        expect(afterRecovery.Deduplicated).toBe(true);
        expect(source.FetchCalls).toBe(1);
    });
});

describe('Platform Drivers: Zoom, Teams, Google Meet, and Attached File', () => {
    const alice = makeUser('11111111-1111-1111-1111-111111111111', 'alice@corp.example', 'Alice');
    const eve = makeUser('33333333-3333-3333-3333-333333333333', 'eve@corp.example', 'Eve');
    const originalFetch = globalThis.fetch;

    beforeEach(() => {
        ClearZoomTranscriptTokenCache();
        ClearTeamsTranscriptTokenCache();
        ClearGoogleMeetTranscriptTokenCache();
    });

    afterEach(() => {
        globalThis.fetch = originalFetch;
        vi.restoreAllMocks();
    });

    it('ZoomTranscriptSource pins recording UUID for OrgCredential auth (ADV-2 recurring/PMI) and blocks SSRF download hosts', async () => {
        const provider = makeProvider({
            ID: MEETING_PROVIDER_IDS.ZOOM,
            Code: 'Zoom',
            Name: 'Zoom',
        });
        const occurrenceAUuid = '/occ/A//2026';
        const doubleEncodedA = EncodeZoomMeetingUuid(occurrenceAUuid);
        expect(doubleEncodedA).toBe(encodeURIComponent(encodeURIComponent(occurrenceAUuid)));

        const requestedUrls: string[] = [];
        const fetchMock = vi.fn(async (input: string | URL) => {
            const url = String(input);
            requestedUrls.push(url);
            if (url.startsWith('https://zoom.us/oauth/token')) {
                return new Response(JSON.stringify({ access_token: 'zoom-s2s-token', expires_in: 3600 }), {
                    status: 200,
                    headers: { 'Content-Type': 'application/json' },
                });
            }
            if (url.includes('/v2/meetings/88811122233/recordings')) {
                return new Response(
                    JSON.stringify({
                        id: 88811122233,
                        uuid: occurrenceAUuid,
                        topic: 'Architecture Review',
                        duration: 30,
                        host_email: 'alice@corp.example',
                        recording_files: [
                            {
                                id: 'rec-vtt-1',
                                file_type: 'TRANSCRIPT',
                                recording_type: 'audio_transcript',
                                status: 'completed',
                                download_url: 'https://us02web.zoom.us/rec/download/abc123',
                            },
                        ],
                    }),
                    { status: 200, headers: { 'Content-Type': 'application/json' } }
                );
            }
            // Exact recorded occurrence A only had Alice + Bob (Eve attended unrecorded occurrence B, not A!)
            if (url === `https://api.zoom.us/v2/past_meetings/${doubleEncodedA}`) {
                return new Response(
                    JSON.stringify({ uuid: occurrenceAUuid, user_email: 'alice@corp.example' }),
                    { status: 200, headers: { 'Content-Type': 'application/json' } }
                );
            }
            if (url.startsWith(`https://api.zoom.us/v2/past_meetings/${doubleEncodedA}/participants`)) {
                return new Response(
                    JSON.stringify({ participants: [{ user_email: 'bob@corp.example', name: 'Bob' }] }),
                    { status: 200, headers: { 'Content-Type': 'application/json' } }
                );
            }
            // If code mistakenly queried ambiguous numeric meeting ID (latest occurrence B), Eve would appear!
            if (url.includes('/v2/past_meetings/88811122233/participants')) {
                return new Response(
                    JSON.stringify({ participants: [{ user_email: 'eve@corp.example', name: 'Eve' }] }),
                    { status: 200, headers: { 'Content-Type': 'application/json' } }
                );
            }
            if (url === 'https://us02web.zoom.us/rec/download/abc123') {
                return new Response('WEBVTT\n\n00:00:01.000 --> 00:00:03.000\nAlice: Approved.\n', {
                    status: 200,
                    headers: { 'Content-Type': 'text/vtt' },
                });
            }
            return new Response('Not found', { status: 404 });
        });
        globalThis.fetch = fetchMock as typeof fetch;

        const resolver: IMeetingCredentialResolver = {
            ResolveForProvider: async () => ({
                Mode: 'OrgCredential',
                Provider: provider,
                OrgCredentialValues: { account_id: 'acc-1', client_id: 'cid-1', client_secret: 'sec-1' },
            }),
        };

        const zoom = new ZoomTranscriptSource();
        const store = new InMemoryTranscriptStore();
        const result = await zoom.RetrieveAndPersist(
            { JoinUrl: 'https://us02web.zoom.us/j/88811122233?pwd=test' },
            provider,
            alice,
            { CredentialResolver: resolver, PersistenceStore: store, Retry: { MaxAttempts: 1 } }
        );

        expect(result.Status).toBe('Ready');
        expect(result.ExternalTranscriptKey).toBe(`zoom:88811122233:${occurrenceAUuid}:rec-vtt-1`);
        expect(result.SegmentCount).toBe(1);
        expect(result.PlainText).toBe('Alice: Approved.');
        // Must NEVER query ambiguous numeric meeting ID for participants
        expect(requestedUrls.some((u) => u.includes('/v2/past_meetings/88811122233'))).toBe(false);

        // ADV-2 NEGATIVE TEST: Eve attended occurrence B, NOT recorded occurrence A -> MUST be rejected!
        await expect(
            zoom.RetrieveAndPersist(
                { JoinUrl: 'https://us02web.zoom.us/j/88811122233' },
                provider,
                eve,
                { CredentialResolver: resolver, PersistenceStore: store, Retry: { MaxAttempts: 1 } }
            )
        ).rejects.toThrow(TranscriptAuthorizationError);

        // SSRF check: untrusted download_url host must throw
        const ssrfFetch = vi.fn(async (input: string | URL) => {
            const url = String(input);
            if (url.includes('/recordings')) {
                return new Response(
                    JSON.stringify({
                        id: 88811122233,
                        uuid: 'uuid-ssrf-1',
                        recording_files: [
                            {
                                id: 'rec-evil',
                                file_type: 'TRANSCRIPT',
                                status: 'completed',
                                download_url: 'https://attacker.example/steal-token',
                            },
                        ],
                    }),
                    { status: 200, headers: { 'Content-Type': 'application/json' } }
                );
            }
            return new Response('Not found', { status: 404 });
        });
        globalThis.fetch = ssrfFetch as typeof fetch;

        await expect(
            zoom.RetrieveAndPersist(
                { ExternalMeetingID: '88811122233' },
                provider,
                alice,
                {
                    CredentialResolver: {
                        ResolveForProvider: async () => ({
                            Mode: 'UserOAuth',
                            Provider: provider,
                            UserAccessToken: 'user-zoom-token',
                        }),
                    },
                    PersistenceStore: store,
                    Retry: { MaxAttempts: 1 },
                }
            )
        ).rejects.toThrow(/untrusted host/i);
    });

    it('TeamsTranscriptSource retrieves Graph WebVTT under OrgCredential and enforces attendee gate', async () => {
        const provider = makeProvider({
            ID: MEETING_PROVIDER_IDS.MICROSOFT_TEAMS,
            Code: 'Teams',
            Name: 'Microsoft Teams',
            ConnectedAccountProvider: 'Microsoft 365',
            TranscriptDriverClass: 'TeamsTranscriptSource',
        });

        const fetchMock = vi.fn(async (input: string | URL) => {
            const url = String(input);
            if (url.includes('login.microsoftonline.com/tenant-1/oauth2/v2.0/token')) {
                return new Response(JSON.stringify({ access_token: 'graph-app-token', expires_in: 3600 }), {
                    status: 200,
                    headers: { 'Content-Type': 'application/json' },
                });
            }
            if (url.includes('/onlineMeetings?')) {
                return new Response(
                    JSON.stringify({
                        value: [
                            {
                                id: 'MSo123',
                                subject: 'Teams Weekly',
                                participants: {
                                    organizer: { upn: 'alice@corp.example' },
                                    attendees: [{ upn: 'bob@corp.example' }],
                                },
                            },
                        ],
                    }),
                    { status: 200, headers: { 'Content-Type': 'application/json' } }
                );
            }
            if (url.includes('/attendanceReports')) {
                return new Response(JSON.stringify({ value: [] }), {
                    status: 200,
                    headers: { 'Content-Type': 'application/json' },
                });
            }
            if (url.endsWith('/transcripts')) {
                return new Response(
                    JSON.stringify({
                        value: [
                            {
                                id: 'tr-graph-9',
                                createdDateTime: '2026-12-04T16:00:00Z',
                            },
                        ],
                    }),
                    { status: 200, headers: { 'Content-Type': 'application/json' } }
                );
            }
            if (url.includes('/transcripts/tr-graph-9/content')) {
                return new Response('WEBVTT\n\n00:00:02.000 --> 00:00:05.000\n<v Alice>Teams note ready.\n', {
                    status: 200,
                    headers: { 'Content-Type': 'text/vtt' },
                });
            }
            return new Response('Not found', { status: 404 });
        });
        globalThis.fetch = fetchMock as typeof fetch;

        const resolver: IMeetingCredentialResolver = {
            ResolveForProvider: async () => ({
                Mode: 'OrgCredential',
                Provider: provider,
                OrgCredentialValues: { tenant_id: 'tenant-1', client_id: 'app-1', client_secret: 'secret-1' },
            }),
        };

        const teams = new TeamsTranscriptSource();
        const store = new InMemoryTranscriptStore();
        const ok = await teams.RetrieveAndPersist(
            {
                JoinUrl: 'https://teams.microsoft.com/l/meetup-join/19%3ameeting_abc',
                OrganizerEmail: 'alice@corp.example',
            },
            provider,
            alice,
            { CredentialResolver: resolver, PersistenceStore: store, Retry: { MaxAttempts: 1 } }
        );

        expect(ok.Status).toBe('Ready');
        expect(ok.ExternalTranscriptKey).toBe('teams:MSo123:tr-graph-9');
        expect(ok.PlainText).toBe('Alice: Teams note ready.');

        await expect(
            teams.RetrieveAndPersist(
                {
                    JoinUrl: 'https://teams.microsoft.com/l/meetup-join/19%3ameeting_abc',
                    OrganizerEmail: 'alice@corp.example',
                },
                provider,
                eve,
                { CredentialResolver: resolver, PersistenceStore: store, Retry: { MaxAttempts: 1 } }
            )
        ).rejects.toThrow(TranscriptAuthorizationError);
    });

    it('GoogleMeetTranscriptSource signs valid RS256 DWD JWTs, verifies cryptographic userinfo sub, and paginates entries', async () => {
        const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
        const privateKeyPem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();

        // Verify RS256 signature directly
        const jwt = CreateGoogleServiceAccountJwt({
            ServiceAccountEmail: 'mj-svc@demo.iam.gserviceaccount.com',
            PrivateKeyPem: privateKeyPem,
            SubjectEmail: 'alice@corp.example',
            Scope: 'https://www.googleapis.com/auth/meetings.space.readonly',
            NowEpochSeconds: 1700000000,
        });
        const [hdr, payload, sig] = jwt.split('.');
        const verifier = createVerify('RSA-SHA256');
        verifier.update(`${hdr}.${payload}`);
        verifier.end();
        expect(verifier.verify(publicKey, Buffer.from(sig, 'base64url'))).toBe(true);

        const provider = makeProvider({
            ID: MEETING_PROVIDER_IDS.GOOGLE_MEET,
            Code: 'GoogleMeet',
            Name: 'Google Meet',
            ConnectedAccountProvider: 'Google',
            TranscriptDriverClass: 'GoogleMeetTranscriptSource',
        });

        const fetchMock = vi.fn(async (input: string | URL, init?: RequestInit) => {
            const url = String(input);
            if (url === 'https://oauth2.googleapis.com/token') {
                const bodyText = String(init?.body ?? '');
                const params = new URLSearchParams(bodyText);
                const assertion = params.get('assertion') ?? '';
                const decodedClaims = JSON.parse(
                    Buffer.from(assertion.split('.')[1] ?? '', 'base64url').toString('utf8')
                ) as { sub: string };
                return new Response(
                    JSON.stringify({ access_token: `token-for-${decodedClaims.sub}`, expires_in: 3600 }),
                    { status: 200, headers: { 'Content-Type': 'application/json' } }
                );
            }
            if (url === 'https://www.googleapis.com/oauth2/v3/userinfo') {
                const auth = String((init?.headers as Record<string, string>)?.Authorization ?? '');
                if (auth.includes('alice@corp.example')) {
                    return new Response(JSON.stringify({ sub: 'sub-alice-1', email: 'alice@corp.example' }), {
                        status: 200,
                        headers: { 'Content-Type': 'application/json' },
                    });
                }
                return new Response(JSON.stringify({ sub: 'sub-eve-9', email: 'eve@corp.example' }), {
                    status: 200,
                    headers: { 'Content-Type': 'application/json' },
                });
            }
            if (url.includes('/v2/conferenceRecords?')) {
                return new Response(
                    JSON.stringify({
                        conferenceRecords: [
                            {
                                name: 'conferenceRecords/conf-77',
                                startTime: '2026-12-04T14:00:00.000Z',
                                endTime: '2026-12-04T14:15:00.000Z',
                            },
                        ],
                    }),
                    { status: 200, headers: { 'Content-Type': 'application/json' } }
                );
            }
            if (url.includes('/v2/conferenceRecords/conf-77/participants')) {
                return new Response(
                    JSON.stringify({
                        participants: [
                            {
                                name: 'conferenceRecords/conf-77/participants/p-alice',
                                signedinUser: { user: 'users/sub-alice-1', displayName: 'Alice' },
                            },
                        ],
                    }),
                    { status: 200, headers: { 'Content-Type': 'application/json' } }
                );
            }
            if (url.endsWith('/v2/conferenceRecords/conf-77/transcripts')) {
                return new Response(
                    JSON.stringify({
                        transcripts: [
                            {
                                name: 'conferenceRecords/conf-77/transcripts/tr-1',
                                state: 'FILE_GENERATED',
                            },
                        ],
                    }),
                    { status: 200, headers: { 'Content-Type': 'application/json' } }
                );
            }
            if (url.includes('/v2/conferenceRecords/conf-77/transcripts/tr-1/entries')) {
                if (url.includes('pageToken=page-2')) {
                    return new Response(
                        JSON.stringify({
                            transcriptEntries: [
                                {
                                    participant: 'conferenceRecords/conf-77/participants/p-alice',
                                    text: 'Second page entry.',
                                    languageCode: 'en-US',
                                    startTime: '2026-12-04T14:00:04.000Z',
                                    endTime: '2026-12-04T14:00:07.000Z',
                                },
                            ],
                        }),
                        { status: 200, headers: { 'Content-Type': 'application/json' } }
                    );
                }
                return new Response(
                    JSON.stringify({
                        transcriptEntries: [
                            {
                                participant: 'conferenceRecords/conf-77/participants/p-alice',
                                text: 'First page entry.',
                                languageCode: 'en-US',
                                startTime: '2026-12-04T14:00:00.000Z',
                                endTime: '2026-12-04T14:00:03.000Z',
                            },
                        ],
                        nextPageToken: 'page-2',
                    }),
                    { status: 200, headers: { 'Content-Type': 'application/json' } }
                );
            }
            return new Response('Not found', { status: 404 });
        });
        globalThis.fetch = fetchMock as typeof fetch;

        const resolver: IMeetingCredentialResolver = {
            ResolveForProvider: async () => ({
                Mode: 'OrgCredential',
                Provider: provider,
                OrgCredentialValues: {
                    service_account_email: 'mj-svc@demo.iam.gserviceaccount.com',
                    private_key: privateKeyPem,
                    delegated_subject_email: 'alice@corp.example',
                },
            }),
        };

        const meet = new GoogleMeetTranscriptSource();
        const store = new InMemoryTranscriptStore();
        const ok = await meet.RetrieveAndPersist(
            { JoinUrl: 'https://meet.google.com/abc-defg-hij', Title: 'Meet Sync' },
            provider,
            alice,
            { CredentialResolver: resolver, PersistenceStore: store, Retry: { MaxAttempts: 1 } }
        );

        expect(ok.Status).toBe('Ready');
        expect(ok.ExternalTranscriptKey).toBe('googlemeet:conferenceRecords/conf-77/transcripts/tr-1');
        expect(ok.SegmentCount).toBe(2);
        expect(ok.Speakers).toEqual(['Alice']);
        expect(ok.DurationMs).toBe(7000);

        // Non-attendee Eve (different Google sub) must be refused even under OrgCredential DWD
        await expect(
            meet.RetrieveAndPersist(
                { JoinUrl: 'https://meet.google.com/abc-defg-hij' },
                provider,
                eve,
                { CredentialResolver: resolver, PersistenceStore: store, Retry: { MaxAttempts: 1 } }
            )
        ).rejects.toThrow(TranscriptAuthorizationError);

        // ADV-4: If nextPageToken remains after MaxEntryPages, throw instead of persisting truncated transcript
        class SmallCapGoogleMeetSource extends GoogleMeetTranscriptSource {
            protected override get MaxEntryPages(): number {
                return 1;
            }
        }
        const cappedStore = new InMemoryTranscriptStore();
        const cappedMeet = new SmallCapGoogleMeetSource();
        await expect(
            cappedMeet.RetrieveAndPersist(
                { JoinUrl: 'https://meet.google.com/abc-defg-hij', Title: 'Long Meet' },
                provider,
                alice,
                { CredentialResolver: resolver, PersistenceStore: cappedStore, Retry: { MaxAttempts: 1 } }
            )
        ).rejects.toThrow(/exceeded maximum pagination limit/i);
        expect(cappedStore.PersistCalls).toBe(0);
    });

    it('AttachedFileTranscriptSource persists inline VTT, respects MJ: Files ACLs, and NEVER bypasses ResolveFileObject (ADV-3)', async () => {
        const denyFileProvider = {
            GetEntityObject: vi.fn(async () => ({
                Load: vi.fn(async () => false),
            })),
        } as Pick<IMetadataProvider, 'GetEntityObject'> as IMetadataProvider;

        const attached = new AttachedFileTranscriptSource(denyFileProvider);
        const store = new InMemoryTranscriptStore();

        const inlineRes = await attached.RetrieveAndPersist(
            {
                Title: 'Uploaded Notes',
                InlineContent: 'WEBVTT\n\n00:00:00.500 --> 00:00:02.500\nAlice: File upload test.\n',
            },
            null,
            alice,
            { PersistenceStore: store, Retry: { MaxAttempts: 1 } }
        );
        expect(inlineRes.Status).toBe('Ready');
        expect(inlineRes.CredentialMode).toBe('LocalFile');
        expect(inlineRes.SegmentCount).toBe(1);

        // File inaccessible to Eve fails closed
        await expect(
            attached.RetrieveAndPersist(
                { TranscriptFileID: 'FILE-PRIVATE-ALICE' },
                null,
                eve,
                { PersistenceStore: store, Retry: { MaxAttempts: 1 } }
            )
        ).rejects.toThrow(/could not be read/i);

        // ADV-3: When ResolveFileObject returns null, NEVER fall back to default storage account / GetDriver
        const readableFileProvider = {
            GetEntityObject: vi.fn(async () => ({
                Load: vi.fn(async () => true),
                ProviderID: 'UNBOUND-PROVIDER-ID',
                ProviderKey: 'secret/other-account/file.vtt',
                Name: 'file.vtt',
                ContentType: 'text/vtt',
            })),
        } as Pick<IMetadataProvider, 'GetEntityObject'> as IMetadataProvider;
        vi.spyOn(FileStorageEngine.Instance, 'Config').mockResolvedValue(undefined);
        vi.spyOn(FileStorageEngine.Instance, 'ResolveFileObject').mockResolvedValue(null);
        const getDriverSpy = vi.spyOn(FileStorageEngine.Instance, 'GetDriver');
        const resolveAccountSpy = vi.spyOn(FileStorageEngine.Instance, 'ResolveStorageAccount');

        const attachedStrict = new AttachedFileTranscriptSource(readableFileProvider);
        await expect(
            attachedStrict.RetrieveAndPersist(
                { TranscriptFileID: 'FILE-UNBOUND' },
                null,
                alice,
                { PersistenceStore: store, Retry: { MaxAttempts: 1 } }
            )
        ).rejects.toThrow(/could not be read/i);
        expect(getDriverSpy).not.toHaveBeenCalled();
        expect(resolveAccountSpy).not.toHaveBeenCalled();
    });

    it('DefaultMeetingCredentialResolver prefers per-user OAuth over org credentials and skips expired tokens', async () => {
        const systemUser = makeUser('00000000-0000-0000-0000-000000000001', 'system@corp.example', 'System');
        vi.spyOn(UserCache.Instance, 'GetSystemUser').mockReturnValue(systemUser);

        const provider = makeProvider({
            ID: MEETING_PROVIDER_IDS.ZOOM,
            ConnectedAccountProvider: 'Zoom',
            OrgCredentialID: 'ORG-CRED-ZOOM',
        });

        const futureDate = new Date(Date.now() + 3600_000);
        const pastDate = new Date(Date.now() - 3600_000);
        const mockAccount = {
            ID: 'ACC-ALICE-1',
            UserID: alice.ID,
            TypeID: '9AEDAB74-7EAD-4151-9057-54B126A7CE7D',
            Type: 'Zoom',
            Status: 'Connected',
            ExpiresAt: futureDate,
        } as MJUserConnectedAccountEntity;
        const mockToken = {
            ID: 'TOK-ALICE-1',
            UserConnectedAccountID: 'ACC-ALICE-1',
            EncryptedTokenJSON: JSON.stringify({ access_token: 'user-oauth-secret-123' }),
        } as MJUserConnectedAccountTokenEntity;

        const activeZoomType = {
            ID: '9AEDAB74-7EAD-4151-9057-54B126A7CE7D',
            Name: 'Zoom',
            Code: 'zoom',
            Status: 'Active',
            IsEnabledForOrg: true,
        };
        const runViewSpy = vi.spyOn(RunView.prototype, 'RunView');
        runViewSpy
            .mockResolvedValueOnce({
                Success: true,
                Results: [mockAccount],
            } as RunViewResult<MJUserConnectedAccountEntity>)
            .mockResolvedValueOnce({
                Success: true,
                Results: [activeZoomType],
            } as RunViewResult)
            .mockResolvedValueOnce({
                Success: true,
                Results: [mockToken],
            } as RunViewResult<MJUserConnectedAccountTokenEntity>);

        const configSpy = vi.spyOn(CredentialEngine.Instance, 'Config').mockResolvedValue(undefined);
        const getCredSpy = vi.spyOn(CredentialEngine.Instance, 'GetCredential').mockResolvedValue({
            values: { account_id: 'org-acc', client_id: 'org-cid', client_secret: 'org-sec' },
        } as Awaited<ReturnType<CredentialEngine['GetCredential']>>);

        const resolver = new DefaultMeetingCredentialResolver();
        const userFirst = await resolver.ResolveForProvider(provider, alice);
        expect(userFirst?.Mode).toBe('UserOAuth');
        expect(userFirst?.UserAccessToken).toBe('user-oauth-secret-123');
        expect(getCredSpy).not.toHaveBeenCalled();

        // Expired per-user OAuth token on a connected account MUST fail closed (never escalate to OrgCredential)
        const expiredAccount = {
            ...mockAccount,
            ExpiresAt: pastDate,
        } as MJUserConnectedAccountEntity;
        runViewSpy
            .mockResolvedValueOnce({
                Success: true,
                Results: [expiredAccount],
            } as RunViewResult<MJUserConnectedAccountEntity>)
            .mockResolvedValueOnce({
                Success: true,
                Results: [activeZoomType],
            } as RunViewResult)
            .mockResolvedValueOnce({
                Success: true,
                Results: [mockToken],
            } as RunViewResult<MJUserConnectedAccountTokenEntity>);

        const expiredBlocked = await resolver.ResolveForProvider(provider, alice);
        expect(expiredBlocked).toBeNull();
        expect(getCredSpy).not.toHaveBeenCalled();

        // OrgCredential fallback works strictly when the user has ZERO non-Disconnected connected accounts
        runViewSpy
            .mockResolvedValueOnce({
                Success: true,
                Results: [],
            } as RunViewResult<MJUserConnectedAccountEntity>)
            .mockResolvedValueOnce({
                Success: true,
                Results: [],
            } as RunViewResult);

        const orgFallback = await resolver.ResolveForProvider(provider, alice);
        expect(orgFallback?.Mode).toBe('OrgCredential');
        expect(orgFallback?.OrgCredentialValues?.client_id).toBe('org-cid');
        expect(configSpy).toHaveBeenCalledWith(false, systemUser, undefined);

        // M13: When user has a connected account that is explicitly denied by binding (unbound agent),
        // MUST fail closed (null) and NOT silently escalate to OrgCredential!
        getCredSpy.mockClear();
        runViewSpy
            .mockResolvedValueOnce({
                Success: true,
                Results: [mockAccount],
            } as RunViewResult<MJUserConnectedAccountEntity>)
            .mockResolvedValueOnce({
                Success: true,
                Results: [activeZoomType],
            } as RunViewResult)
            .mockResolvedValueOnce({
                Success: true,
                Results: [],
            } as RunViewResult);

        const deniedByBinding = await resolver.ResolveForProvider(provider, alice, { AgentId: 'agent-unbound-99' });
        expect(deniedByBinding).toBeNull();
        expect(getCredSpy).not.toHaveBeenCalled();
    });

    it('DefaultTranscriptPersistenceStore persists Private transcript/run/segments and enforces caller RLS on cross-user dedup', async () => {
        const systemUser = makeUser('00000000-0000-0000-0000-000000000001', 'system@corp.example', 'System');
        vi.spyOn(UserCache.Instance, 'GetSystemUser').mockReturnValue(systemUser);

        const createdTranscripts: Array<Record<string, string | number | boolean | Date | null>> = [];
        const createdRuns: Array<Record<string, string | number | boolean | Date | null>> = [];
        const createdSegments: Array<Record<string, string | number | boolean | Date | null>> = [];

        let seqCounter = 0;
        const mockProvider = {
            GetEntityObject: vi.fn(async (entityName: string) => {
                seqCounter += 1;
                const rec: Record<string, string | number | boolean | Date | null> = { ID: `${entityName}-${seqCounter}` };
                const entityObj = Object.assign(rec, {
                    NewRecord: vi.fn(),
                    Save: vi.fn(async () => true),
                    LatestResult: { Message: '' },
                });
                if (entityName === 'MJ: Transcripts') createdTranscripts.push(rec);
                if (entityName === 'MJ: Transcription Runs') createdRuns.push(rec);
                if (entityName === 'MJ: Transcript Segments') createdSegments.push(rec);
                return entityObj as BaseEntity;
            }),
        } as Pick<IMetadataProvider, 'GetEntityObject'> as IMetadataProvider;

        const store = new DefaultTranscriptPersistenceStore(mockProvider);
        const parsed = ParseWebVttTranscript(
            'WEBVTT\n\n00:00:01.000 --> 00:00:04.000\n<v Alice>First utterance.\n\n00:00:05.000 --> 00:00:09.000\n<v Bob>Second utterance.\n'
        );

        const persisted = await store.PersistTranscript({
            Title: 'Board Sync',
            SourceKind: 'ExternalImport',
            OwnerUserID: alice.ID,
            MeetingProviderID: MEETING_PROVIDER_IDS.ZOOM,
            ExternalTranscriptKey: 'zoom:123:file-1',
            HostEntityID: null,
            HostRecordID: null,
            LanguageCode: 'en-US',
            ProviderName: 'Zoom',
            Parsed: parsed,
            DurationMs: parsed.DurationMs,
            Metadata: { sourceProvider: 'Zoom' },
        });

        expect(persisted.SegmentCount).toBe(2);
        expect(persisted.WordCount).toBe(4);
        expect(persisted.DurationMs).toBe(9000);
        expect(createdTranscripts).toHaveLength(1);
        expect(createdTranscripts[0].VisibilityScope).toBe('Private');
        expect(createdTranscripts[0].Status).toBe('Ready');
        expect(createdTranscripts[0].OwnerUserID).toBe(alice.ID);
        expect(createdRuns).toHaveLength(1);
        expect(createdRuns[0].RunKind).toBe('Import');
        expect(createdRuns[0].Status).toBe('Completed');
        expect(createdSegments).toHaveLength(2);
        expect(createdSegments[0].StartMs).toBe(1000);
        expect(createdSegments[1].EndMs).toBe(9000);

        // Cross-user lookup when Eve cannot read Alice's Private transcript must return CanCallerRead=false & empty PlainText
        const runViewSpy = vi.spyOn(RunView.prototype, 'RunView');
        runViewSpy
            .mockResolvedValueOnce({
                Success: true,
                Results: [
                    {
                        ID: 'TR-ALICE',
                        OwnerUserID: alice.ID,
                        ActiveTranscriptionRunID: 'RUN-ALICE',
                        SegmentCount: 2,
                        WordCount: 4,
                        DurationMs: 9000,
                    } as MJTranscriptEntity,
                ],
            } as RunViewResult<MJTranscriptEntity>)
            .mockResolvedValueOnce({
                Success: true,
                Results: [],
            } as RunViewResult<MJTranscriptEntity>);

        const crossUserLookup = await store.FindExistingByExternalKey(
            MEETING_PROVIDER_IDS.ZOOM,
            'zoom:123:file-1',
            eve
        );
        expect(crossUserLookup?.CanCallerRead).toBe(false);
        expect(crossUserLookup?.PlainText).toBe('');
        // Ensure zero leakage of segments on denied lookup (only 2 RunView calls, not 3)
        expect(runViewSpy).toHaveBeenCalledTimes(2);
    });

    it('GetMeetingTranscriptAction validates inputs and maps TranscriptAuthorizationError to NOT_AUTHORIZED', async () => {
        const action = new GetMeetingTranscriptAction();
        const mockActionEntity = { ID: 'ACT-1', Name: 'Get Meeting Transcript' } as MJActionEntity;

        const missingParams = await action.Run({
            Action: mockActionEntity,
            ContextUser: alice,
            Params: [],
            Filters: [],
        });
        expect(missingParams.Success).toBe(false);
        expect(missingParams.ResultCode).toBe('INVALID_PARAMS');

        const mismatchedHost = await action.Run({
            Action: mockActionEntity,
            ContextUser: alice,
            Params: [
                { Name: 'JoinUrl', Value: 'https://us02web.zoom.us/j/12345678901', Type: 'Input' },
                { Name: 'HostEntityID', Value: 'ENT-1', Type: 'Input' },
            ],
            Filters: [],
        });
        expect(mismatchedHost.Success).toBe(false);
        expect(mismatchedHost.ResultCode).toBe('INVALID_PARAMS');

        // Verify ClassFactory registration for all 4 drivers
        const drivers = [
            'ZoomTranscriptSource',
            'TeamsTranscriptSource',
            'GoogleMeetTranscriptSource',
            'AttachedFileTranscriptSource',
        ];
        for (const key of drivers) {
            const instance = MJGlobal.Instance.ClassFactory.CreateInstance<BaseTranscriptSource>(
                BaseTranscriptSource,
                key
            );
            expect(instance).not.toBeNull();
            expect(instance?.SourceKey).toBe(key);
        }

        // Mock RunView to return Zoom provider + stub driver throwing TranscriptAuthorizationError
        vi.spyOn(RunView.prototype, 'RunView').mockResolvedValue({
            Success: true,
            Results: [makeProvider({ TranscriptDriverClass: 'ZoomTranscriptSource' })],
        } as RunViewResult<MJMeetingProviderEntity>);
        vi.spyOn(ZoomTranscriptSource.prototype, 'RetrieveAndPersist').mockRejectedValue(
            new TranscriptAuthorizationError('Not a meeting participant')
        );

        const denied = await action.Run({
            Action: mockActionEntity,
            ContextUser: eve,
            Params: [{ Name: 'JoinUrl', Value: 'https://us02web.zoom.us/j/12345678901', Type: 'Input' }],
            Filters: [],
        });
        expect(denied.Success).toBe(false);
        expect(denied.ResultCode).toBe('NOT_AUTHORIZED');
    });

    it('F22: Zoom invited attendee who did NOT join passes OrgCredential check while non-attendee is refused', async () => {
        const invitedBob = makeUser('22222222-2222-2222-2222-222222222222', 'bob@corp.example', 'Bob');
        const provider = makeProvider({ ID: MEETING_PROVIDER_IDS.ZOOM, Code: 'Zoom', Name: 'Zoom' });
        const fetchMock = vi.fn(async (input: string | URL) => {
            const url = String(input);
            if (url.startsWith('https://zoom.us/oauth/token')) {
                return new Response(JSON.stringify({ access_token: 'zoom-s2s-f22', expires_in: 3600 }), { status: 200 });
            }
            if (url.includes('/v2/meetings/77711122233/recordings')) {
                return new Response(
                    JSON.stringify({
                        id: 77711122233,
                        uuid: 'occ-f22-uuid',
                        topic: 'Invited Check',
                        host_email: 'alice@corp.example',
                        recording_files: [
                            {
                                id: 'rec-f22',
                                file_type: 'TRANSCRIPT',
                                status: 'completed',
                                download_url: 'https://us02web.zoom.us/rec/download/f22',
                            },
                        ],
                    }),
                    { status: 200 }
                );
            }
            if (url === 'https://api.zoom.us/v2/meetings/77711122233') {
                return new Response(
                    JSON.stringify({
                        id: 77711122233,
                        type: 2,
                        host_email: 'alice@corp.example',
                        settings: {
                            meeting_invitees: [{ email: 'bob@corp.example' }],
                        },
                    }),
                    { status: 200 }
                );
            }
            if (url === 'https://api.zoom.us/v2/past_meetings/occ-f22-uuid') {
                return new Response(JSON.stringify({ uuid: 'occ-f22-uuid', user_email: 'alice@corp.example' }), { status: 200 });
            }
            if (url.startsWith('https://api.zoom.us/v2/past_meetings/occ-f22-uuid/participants')) {
                // Only Alice joined; Bob was invited but did NOT join
                return new Response(JSON.stringify({ participants: [{ user_email: 'alice@corp.example', name: 'Alice' }] }), { status: 200 });
            }
            if (url === 'https://us02web.zoom.us/rec/download/f22') {
                return new Response('WEBVTT\n\n00:00:01.000 --> 00:00:03.000\nAlice: Summary for Bob.\n', { status: 200 });
            }
            return new Response('Not found', { status: 404 });
        });
        globalThis.fetch = fetchMock as typeof fetch;

        const resolver: IMeetingCredentialResolver = {
            ResolveForProvider: async () => ({
                Mode: 'OrgCredential',
                Provider: provider,
                OrgCredentialValues: { account_id: 'acc-f22', client_id: 'cid-f22', client_secret: 'sec-f22' },
            }),
        };

        const zoom = new ZoomTranscriptSource();
        const store = new InMemoryTranscriptStore();
        const ok = await zoom.RetrieveAndPersist(
            { JoinUrl: 'https://us02web.zoom.us/j/77711122233' },
            provider,
            invitedBob,
            { CredentialResolver: resolver, PersistenceStore: store, Retry: { MaxAttempts: 1 } }
        );
        expect(ok.Status).toBe('Ready');

        await expect(
            zoom.RetrieveAndPersist(
                { JoinUrl: 'https://us02web.zoom.us/j/77711122233' },
                provider,
                eve,
                { CredentialResolver: resolver, PersistenceStore: store, Retry: { MaxAttempts: 1 } }
            )
        ).rejects.toThrow(TranscriptAuthorizationError);
    });

    it('F22: Google Meet derives DWD delegation subject strictly on server from contextUser (ignores caller OrganizerEmail) and authorizes invited Calendar attendees', async () => {
        const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
        const privateKeyPem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();
        const invitedBob = makeUser('22222222-2222-2222-2222-222222222222', 'bob@corp.example', 'Bob');
        const provider = makeProvider({
            ID: MEETING_PROVIDER_IDS.GOOGLE_MEET,
            Code: 'GoogleMeet',
            Name: 'Google Meet',
            ConnectedAccountProvider: 'Google',
            TranscriptDriverClass: 'GoogleMeetTranscriptSource',
        });

        const observedDwdSubjects: string[] = [];
        const fetchMock = vi.fn(async (input: string | URL, init?: RequestInit) => {
            const url = String(input);
            if (url === 'https://oauth2.googleapis.com/token') {
                const bodyText = String(init?.body ?? '');
                const params = new URLSearchParams(bodyText);
                const assertion = params.get('assertion') ?? '';
                const decodedClaims = JSON.parse(
                    Buffer.from(assertion.split('.')[1] ?? '', 'base64url').toString('utf8')
                ) as { sub: string };
                observedDwdSubjects.push(decodedClaims.sub);
                return new Response(
                    JSON.stringify({ access_token: `token-for-${decodedClaims.sub}`, expires_in: 3600 }),
                    { status: 200 }
                );
            }
            if (url === 'https://www.googleapis.com/oauth2/v3/userinfo') {
                const auth = String((init?.headers as Record<string, string>)?.Authorization ?? '');
                if (auth.includes('bob@corp.example')) {
                    return new Response(JSON.stringify({ sub: 'sub-bob-2', email: 'bob@corp.example' }), { status: 200 });
                }
                return new Response(JSON.stringify({ sub: 'sub-eve-9', email: 'eve@corp.example' }), { status: 200 });
            }
            if (url.includes('/v2/conferenceRecords?')) {
                return new Response(
                    JSON.stringify({
                        conferenceRecords: [
                            { name: 'conferenceRecords/conf-f22', startTime: '2026-12-04T14:00:00.000Z', endTime: '2026-12-04T14:15:00.000Z' },
                        ],
                    }),
                    { status: 200 }
                );
            }
            if (url.includes('/v2/conferenceRecords/conf-f22/participants')) {
                // Only Alice joined; Bob was invited on Alice's Calendar event but did NOT join
                return new Response(
                    JSON.stringify({
                        participants: [
                            {
                                name: 'conferenceRecords/conf-f22/participants/p-alice',
                                signedinUser: {
                                    user: 'users/sub-alice-1',
                                    displayName: 'Alice',
                                    email: 'alice@corp.example',
                                },
                            },
                        ],
                    }),
                    { status: 200 }
                );
            }
            if (url.includes('https://www.googleapis.com/calendar/v3/calendars/primary/events')) {
                const auth = String((init?.headers as Record<string, string>)?.Authorization ?? '');
                // Only Alice's authoritative calendar holds the real event; Bob's or Eve's calendar must NOT be trusted!
                if (!auth.includes('alice@corp.example')) {
                    return new Response(JSON.stringify({ items: [] }), { status: 200 });
                }
                return new Response(
                    JSON.stringify({
                        items: [
                            {
                                status: 'confirmed',
                                hangoutLink: 'https://meet.google.com/abc-defg-hij',
                                start: { dateTime: '2026-12-04T14:00:00.000Z' },
                                organizer: { email: 'alice@corp.example' },
                                attendees: [
                                    { email: 'bob@corp.example', responseStatus: 'accepted' },
                                    { email: 'declined@corp.example', responseStatus: 'declined' },
                                ],
                            },
                        ],
                    }),
                    { status: 200 }
                );
            }
            if (url.endsWith('/v2/conferenceRecords/conf-f22/transcripts')) {
                return new Response(
                    JSON.stringify({ transcripts: [{ name: 'conferenceRecords/conf-f22/transcripts/tr-f22', state: 'FILE_GENERATED' }] }),
                    { status: 200 }
                );
            }
            if (url.includes('/v2/conferenceRecords/conf-f22/transcripts/tr-f22/entries')) {
                return new Response(
                    JSON.stringify({
                        transcriptEntries: [
                            { participant: 'conferenceRecords/conf-f22/participants/p-alice', text: 'Update for Bob.', startTime: '2026-12-04T14:00:00.000Z', endTime: '2026-12-04T14:00:03.000Z' },
                        ],
                    }),
                    { status: 200 }
                );
            }
            return new Response('Not found', { status: 404 });
        });
        globalThis.fetch = fetchMock as typeof fetch;

        const resolver: IMeetingCredentialResolver = {
            ResolveForProvider: async () => ({
                Mode: 'OrgCredential',
                Provider: provider,
                OrgCredentialValues: {
                    service_account_email: 'mj-svc@demo.iam.gserviceaccount.com',
                    private_key: privateKeyPem,
                },
            }),
        };

        const meet = new GoogleMeetTranscriptSource();
        const store = new InMemoryTranscriptStore();

        // Caller supplies spoofed OrganizerEmail: MUST NEVER be used as DWD sub!
        // Meet API calls use bob@corp.example; Calendar lookup queries verified joined participant alice@corp.example.
        const ok = await meet.RetrieveAndPersist(
            { JoinUrl: 'https://meet.google.com/abc-defg-hij', OrganizerEmail: 'ceo@corp.example' },
            provider,
            invitedBob,
            { CredentialResolver: resolver, PersistenceStore: store, Retry: { MaxAttempts: 1 } }
        );
        expect(ok.Status).toBe('Ready');
        expect(observedDwdSubjects.length).toBeGreaterThan(0);
        expect(observedDwdSubjects).toContain('bob@corp.example');
        expect(observedDwdSubjects).toContain('alice@corp.example');
        expect(observedDwdSubjects).not.toContain('ceo@corp.example');

        // Declined invitee is REFUSED!
        const declinedUser = makeUser('55555555-5555-4555-8555-555555555555', 'declined@corp.example', 'Declined');
        await expect(
            meet.RetrieveAndPersist(
                { JoinUrl: 'https://meet.google.com/abc-defg-hij' },
                provider,
                declinedUser,
                { CredentialResolver: resolver, PersistenceStore: store, Retry: { MaxAttempts: 1 } }
            )
        ).rejects.toThrow(TranscriptAuthorizationError);
    });

    it('F25: DefaultTranscriptPersistenceStore refuses HostEntityID/HostRecordID when contextUser cannot read the host record', async () => {
        const systemUser = makeUser('00000000-0000-0000-0000-000000000001', 'system@corp.example', 'System');
        vi.spyOn(UserCache.Instance, 'GetSystemUser').mockReturnValue(systemUser);

        const hostEntityId = '99999999-9999-4999-8999-999999999999';
        const hostRecordId = '88888888-8888-4888-8888-888888888888';
        const getEntitySpy = vi.fn();
        const mockProvider = {
            Entities: [
                {
                    ID: hostEntityId,
                    Name: 'Secret Meetings',
                    PrimaryKeys: [{ Name: 'ID', IsPrimaryKey: true }],
                    FirstPrimaryKey: { Name: 'ID', IsPrimaryKey: true },
                    GetUserPermisions: () => ({ CanRead: true }),
                },
            ],
            RunView: vi.fn(async () => ({ Success: true, Results: [] })),
            GetEntityObject: getEntitySpy,
        } as unknown as IMetadataProvider;

        const store = new DefaultTranscriptPersistenceStore(mockProvider);
        const parsed = ParseWebVttTranscript('WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nAlice: Hi.\n');

        await expect(
            store.PersistTranscript({
                Title: 'Unauthorized Host Link',
                SourceKind: 'ExternalImport',
                OwnerUserID: eve.ID,
                ContextUser: eve,
                MeetingProviderID: MEETING_PROVIDER_IDS.ZOOM,
                ExternalTranscriptKey: 'zoom:f25:1',
                HostEntityID: hostEntityId,
                HostRecordID: hostRecordId,
                LanguageCode: 'en-US',
                ProviderName: 'Zoom',
                Parsed: parsed,
                DurationMs: parsed.DurationMs,
                Metadata: { sourceProvider: 'Zoom' },
            })
        ).rejects.toThrow(TranscriptAuthorizationError);

        expect(getEntitySpy).not.toHaveBeenCalled();

        // Positive case: when contextUser CAN read the host record, PersistTranscript succeeds and links HostEntityID/HostRecordID
        const savedTranscripts: Array<Record<string, unknown>> = [];
        const allowedProvider = {
            Entities: [
                {
                    ID: hostEntityId,
                    Name: 'Accessible Meetings',
                    PrimaryKeys: [{ Name: 'ID', IsPrimaryKey: true }],
                    FirstPrimaryKey: { Name: 'ID', IsPrimaryKey: true },
                    GetUserPermisions: () => ({ CanRead: true }),
                },
            ],
            RunView: vi.fn(async () => ({ Success: true, Results: [{ ID: hostRecordId }] })),
            GetEntityObject: vi.fn(async (entityName: string) => {
                const rec: Record<string, unknown> = { ID: `${entityName}-ok` };
                const obj = Object.assign(rec, {
                    NewRecord: vi.fn(),
                    Save: vi.fn(async () => true),
                    LatestResult: { Message: '' },
                });
                if (entityName === 'MJ: Transcripts') savedTranscripts.push(rec);
                return obj as BaseEntity;
            }),
        } as unknown as IMetadataProvider;

        const allowedStore = new DefaultTranscriptPersistenceStore(allowedProvider);
        const linked = await allowedStore.PersistTranscript({
            Title: 'Authorized Host Link',
            SourceKind: 'ExternalImport',
            OwnerUserID: alice.ID,
            ContextUser: alice,
            MeetingProviderID: MEETING_PROVIDER_IDS.ZOOM,
            ExternalTranscriptKey: 'zoom:f25:ok',
            HostEntityID: hostEntityId,
            HostRecordID: hostRecordId,
            LanguageCode: 'en-US',
            ProviderName: 'Zoom',
            Parsed: parsed,
            DurationMs: parsed.DurationMs,
            Metadata: { sourceProvider: 'Zoom' },
        });
        expect(linked.SegmentCount).toBe(1);
        expect(savedTranscripts[0].HostEntityID).toBe(hostEntityId);
        expect(savedTranscripts[0].HostRecordID).toBe(hostRecordId);

        // F25 adversarial: pipe-delimited SQL injection in HostRecordID MUST be rejected BEFORE RunView!
        const injectionRunView = vi.fn(async () => ({ Success: true, Results: [{ ID: hostRecordId }] }));
        const injectionProvider = {
            Entities: [
                {
                    ID: hostEntityId,
                    Name: 'Accessible Meetings',
                    PrimaryKeys: [{ Name: 'ID', Type: 'uniqueidentifier', NeedsQuotes: true }],
                    GetUserPermisions: () => ({ CanRead: true }),
                },
            ],
            RunView: injectionRunView,
            GetEntityObject: vi.fn(),
        } as unknown as IMetadataProvider;
        const injectionStore = new DefaultTranscriptPersistenceStore(injectionProvider);

        for (const maliciousKey of ["'1'|'1'", "1=1 OR ID|88888888-8888-4888-8888-888888888888", 'UnknownCol|123']) {
            await expect(
                injectionStore.VerifyHostRecordReadAccess(hostEntityId, maliciousKey, eve)
            ).rejects.toThrow(TranscriptAuthorizationError);
        }
        expect(injectionRunView).not.toHaveBeenCalled();
    });

    it('F22: Teams authorizes invited attendee via verified connected-account UPN/ExternalAccountID and RunHostOwnedScheduledTranscriptFetch runs strictly under hostUser', async () => {
        const provider = makeProvider({
            ID: MEETING_PROVIDER_IDS.MICROSOFT_TEAMS,
            Code: 'Teams',
            Name: 'Microsoft Teams',
            ConnectedAccountProvider: 'Microsoft 365',
            TranscriptDriverClass: 'TeamsTranscriptSource',
        });
        // User's MJ Email differs from their M365 UPN, but their server-managed ConnectedAccount carries ExternalEmail / ExternalAccountID
        const upnUser = makeUser('44444444-4444-4444-8444-444444444444', 'j.smith@alias.example', 'Jordan');

        globalThis.fetch = vi.fn(async (input: string | URL) => {
            const url = String(input);
            if (url.includes('login.microsoftonline.com')) {
                return new Response(JSON.stringify({ access_token: 'graph-tok-f22', expires_in: 3600 }), { status: 200 });
            }
            if (url.includes('/onlineMeetings?')) {
                return new Response(
                    JSON.stringify({
                        value: [
                            {
                                id: 'MSo-upn-1',
                                subject: 'UPN Invited Check',
                                participants: {
                                    organizer: { upn: 'alice@corp.example' },
                                    attendees: [{ upn: 'jordan.smith@tenant.onmicrosoft.com', identity: { user: { id: 'aad-oid-jordan' } } }],
                                },
                            },
                        ],
                    }),
                    { status: 200 }
                );
            }
            if (url.includes('/attendanceReports')) {
                // Invited attendee never joined!
                return new Response(JSON.stringify({ value: [] }), { status: 200 });
            }
            if (url.endsWith('/transcripts')) {
                return new Response(JSON.stringify({ value: [{ id: 'tr-upn-1', createdDateTime: '2026-12-04T16:00:00Z' }] }), { status: 200 });
            }
            if (url.includes('/transcripts/tr-upn-1/content')) {
                return new Response('WEBVTT\n\n00:00:01.000 --> 00:00:03.000\n<v Alice>Invited UPN access ok.\n', { status: 200 });
            }
            return new Response('Not found', { status: 404 });
        }) as typeof fetch;

        const resolverWithVerifiedUpn: IMeetingCredentialResolver = {
            ResolveForProvider: async () => ({
                Mode: 'OrgCredential',
                Provider: provider,
                OrgCredentialValues: { tenant_id: 'tenant-1', client_id: 'app-1', client_secret: 'sec-1' },
                VerifiedExternalEmails: ['jordan.smith@tenant.onmicrosoft.com'],
                VerifiedExternalAccountIDs: ['aad-oid-jordan'],
            }),
        };

        const teams = new TeamsTranscriptSource();
        const store = new InMemoryTranscriptStore();
        const res = await teams.RetrieveAndPersist(
            { JoinUrl: 'https://teams.microsoft.com/l/meetup-join/19%3ameeting_upn', OrganizerEmail: 'alice@corp.example' },
            provider,
            upnUser,
            { CredentialResolver: resolverWithVerifiedUpn, PersistenceStore: store, Retry: { MaxAttempts: 1 } }
        );
        expect(res.Status).toBe('Ready');

        // RunHostOwnedScheduledTranscriptFetch requires authenticated hostUser and processes batch cleanly
        await expect(
            RunHostOwnedScheduledTranscriptFetch([], { ID: '' } as UserInfo)
        ).rejects.toThrow(TranscriptAuthorizationError);

        const batch = await RunHostOwnedScheduledTranscriptFetch(
            [{ Title: 'Inline Scheduled', InlineContent: 'WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nAlice: Done.\n' }],
            alice,
            { PersistenceStore: store }
        );
        expect(batch.HostUserID).toBe(alice.ID);
        expect(batch.ReadyCount).toBe(1);
        expect(batch.FailedCount).toBe(0);
    });

    it('F26: AttachedFileTranscriptSource deduplicates repeated runs for the same TranscriptFileID and sanitizes upstream transcript errors', async () => {
        const readableFileProvider = {
            GetEntityObject: vi.fn(async () => ({
                Load: vi.fn(async () => true),
                ProviderID: 'PROV-1',
                ProviderKey: 'transcripts/call-1.vtt',
                Name: 'call-1.vtt',
                ContentType: 'text/vtt',
            })),
        } as Pick<IMetadataProvider, 'GetEntityObject'> as IMetadataProvider;

        vi.spyOn(FileStorageEngine.Instance, 'Config').mockResolvedValue(undefined);
        vi.spyOn(FileStorageEngine.Instance, 'ResolveFileObject').mockResolvedValue({
            ObjectKey: 'transcripts/call-1.vtt',
            Driver: {
                GetObject: vi.fn(async () =>
                    new TextEncoder().encode('WEBVTT\n\n00:00:01.000 --> 00:00:03.000\nAlice: Dedup me.\n')
                ),
            },
        } as unknown as Awaited<ReturnType<typeof FileStorageEngine.Instance.ResolveFileObject>>);

        const attached = new AttachedFileTranscriptSource(readableFileProvider);
        const store = new InMemoryTranscriptStore();

        const first = await attached.RetrieveAndPersist(
            { TranscriptFileID: 'FILE-DEDUP-1', Title: 'Call 1' },
            null,
            alice,
            { PersistenceStore: store, Retry: { MaxAttempts: 1 } }
        );
        const second = await attached.RetrieveAndPersist(
            { TranscriptFileID: 'FILE-DEDUP-1', Title: 'Call 1' },
            null,
            alice,
            { PersistenceStore: store, Retry: { MaxAttempts: 1 } }
        );

        expect(first.Status).toBe('Ready');
        expect(first.Deduplicated).toBe(false);
        expect(second.Status).toBe('Ready');
        expect(second.Deduplicated).toBe(true);
        expect(second.TranscriptID).toBe(first.TranscriptID);
        expect(store.PersistCalls).toBe(1);

        // F26 adversarial: passing BOTH TranscriptFileID and InlineContent MUST be refused!
        await expect(
            attached.RetrieveAndPersist(
                {
                    TranscriptFileID: 'FILE-VICTIM-PRIVATE',
                    InlineContent: 'WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nSpoofed.\n',
                },
                null,
                eve,
                { PersistenceStore: store, Retry: { MaxAttempts: 1 } }
            )
        ).rejects.toThrow(/cannot both be specified/i);

        // F26 adversarial: deduplicated import with unauthorized HostRecordID MUST still be refused!
        const storeWithHostGuard: ITranscriptPersistenceStore = {
            FindExistingByExternalKey: store.FindExistingByExternalKey.bind(store),
            PersistTranscript: store.PersistTranscript.bind(store),
            VerifyHostRecordReadAccess: async () => {
                throw new TranscriptAuthorizationError('Host record unreadable', 'HOST_RECORD_NOT_READABLE');
            },
        };
        await expect(
            attached.RetrieveAndPersist(
                {
                    TranscriptFileID: 'FILE-DEDUP-1',
                    HostEntityID: '99999999-9999-4999-8999-999999999999',
                    HostRecordID: '88888888-8888-4888-8888-888888888888',
                },
                null,
                alice,
                { PersistenceStore: storeWithHostGuard, Retry: { MaxAttempts: 1 } }
            )
        ).rejects.toThrow(TranscriptAuthorizationError);

        // F22 adversarial: Teams path traversal in OrganizerEmail ('..') MUST be rejected!
        const teamsProvider = makeProvider({
            ID: MEETING_PROVIDER_IDS.MICROSOFT_TEAMS,
            Code: 'Teams',
            Name: 'Microsoft Teams',
        });
        const teams = new TeamsTranscriptSource();
        await expect(
            teams.RetrieveAndPersist(
                { ExternalMeetingID: 'meeting-1', OrganizerEmail: '..' },
                teamsProvider,
                alice,
                {
                    CredentialResolver: {
                        ResolveForProvider: async () => ({
                            Mode: 'OrgCredential',
                            Provider: teamsProvider,
                            OrgCredentialValues: { tenant_id: 't', client_id: 'c', client_secret: 's' },
                        }),
                    },
                    PersistenceStore: store,
                    Retry: { MaxAttempts: 1 },
                }
            )
        ).rejects.toThrow(/Invalid OrganizerEmail/i);

        // Sanitized upstream error test for ZoomTranscriptSource
        const zoomProvider = makeProvider({ ID: MEETING_PROVIDER_IDS.ZOOM });
        globalThis.fetch = vi.fn(async () => new Response('RAW_UPSTREAM_SECRET_500_BODY_LEAK', { status: 500 })) as typeof fetch;
        const zoom = new ZoomTranscriptSource();
        await expect(
            zoom.RetrieveAndPersist(
                { ExternalMeetingID: '88811122233' },
                zoomProvider,
                alice,
                {
                    CredentialResolver: {
                        ResolveForProvider: async () => ({
                            Mode: 'UserOAuth',
                            Provider: zoomProvider,
                            UserAccessToken: 'tok-1',
                        }),
                    },
                    PersistenceStore: store,
                    Retry: { MaxAttempts: 1 },
                }
            )
        ).rejects.toSatisfy((err: Error) => {
            expect(err.message).toContain('500');
            expect(err.message).not.toContain('RAW_UPSTREAM_SECRET_500_BODY_LEAK');
            return true;
        });
    });

    it('F22: Zoom excludes auto-approval (approval_type: 0) self-registrants and paginates manual-approval (approval_type: 1) registrants', async () => {
        const provider = makeProvider({ ID: MEETING_PROVIDER_IDS.ZOOM });
        const selfRegUser = makeUser('66666666-6666-4666-8666-666666666666', 'selfreg@corp.example', 'SelfReg');
        const manualRegUser = makeUser('77777777-7777-4777-8777-777777777777', 'manualreg@corp.example', 'ManualReg');
        const resolver: IMeetingCredentialResolver = {
            ResolveForProvider: async () => ({
                Mode: 'OrgCredential',
                Provider: provider,
                OrgCredentialValues: { account_id: 'acc-1', client_id: 'cid-1', client_secret: 'sec-1' },
            }),
        };

        // 1) approval_type: 0 (auto-approval) -> /registrants MUST NOT be fetched and selfRegUser MUST be refused!
        ClearZoomTranscriptTokenCache();
        let registrantsCalledForAuto = false;
        globalThis.fetch = vi.fn(async (input: string | URL) => {
            const url = String(input);
            if (url.includes('zoom.us/oauth/token')) {
                return new Response(JSON.stringify({ access_token: 'tok-auto', expires_in: 3600 }), { status: 200 });
            }
            if (url.includes('/meetings/99911122233/recordings')) {
                return new Response(
                    JSON.stringify({
                        id: 99911122233,
                        uuid: 'uuid-auto-1',
                        host_email: 'alice@corp.example',
                        recording_files: [
                            { id: 'f-vtt', file_type: 'TRANSCRIPT', status: 'completed', download_url: 'https://us02web.zoom.us/rec/download/vtt-auto' },
                        ],
                    }),
                    { status: 200 }
                );
            }
            if (url.includes('/past_meetings/uuid-auto-1/participants')) {
                return new Response(JSON.stringify({ participants: [{ user_email: 'alice@corp.example' }] }), { status: 200 });
            }
            if (url.includes('/past_meetings/uuid-auto-1')) {
                return new Response(JSON.stringify({ uuid: 'uuid-auto-1', user_email: 'alice@corp.example' }), { status: 200 });
            }
            if (url.includes('/meetings/99911122233/registrants')) {
                registrantsCalledForAuto = true;
                return new Response(JSON.stringify({ registrants: [{ email: 'selfreg@corp.example' }] }), { status: 200 });
            }
            if (url.endsWith('/meetings/99911122233')) {
                return new Response(
                    JSON.stringify({
                        id: 99911122233,
                        type: 2,
                        host_email: 'alice@corp.example',
                        settings: { approval_type: 0, meeting_invitees: [] },
                    }),
                    { status: 200 }
                );
            }
            return new Response('Not found', { status: 404 });
        }) as typeof fetch;

        const zoomAuto = new ZoomTranscriptSource();
        const store = new InMemoryTranscriptStore();
        await expect(
            zoomAuto.RetrieveAndPersist(
                { ExternalMeetingID: '99911122233' },
                provider,
                selfRegUser,
                { CredentialResolver: resolver, PersistenceStore: store, Retry: { MaxAttempts: 1 } }
            )
        ).rejects.toThrow(TranscriptAuthorizationError);
        expect(registrantsCalledForAuto).toBe(false);

        // 2) approval_type: 1 (manual approval) -> paginates registrants and authorizes manualRegUser on page 2!
        ClearZoomTranscriptTokenCache();
        globalThis.fetch = vi.fn(async (input: string | URL) => {
            const url = String(input);
            if (url.includes('zoom.us/oauth/token')) {
                return new Response(JSON.stringify({ access_token: 'tok-man', expires_in: 3600 }), { status: 200 });
            }
            if (url.includes('/meetings/99911122244/recordings')) {
                return new Response(
                    JSON.stringify({
                        id: 99911122244,
                        uuid: 'uuid-man-1',
                        host_email: 'alice@corp.example',
                        recording_files: [
                            { id: 'f-vtt', file_type: 'TRANSCRIPT', status: 'completed', download_url: 'https://us02web.zoom.us/rec/download/vtt-man' },
                        ],
                    }),
                    { status: 200 }
                );
            }
            if (url.includes('/past_meetings/uuid-man-1/participants')) {
                return new Response(JSON.stringify({ participants: [{ user_email: 'alice@corp.example' }] }), { status: 200 });
            }
            if (url.includes('/past_meetings/uuid-man-1')) {
                return new Response(JSON.stringify({ uuid: 'uuid-man-1', user_email: 'alice@corp.example' }), { status: 200 });
            }
            if (url.includes('/meetings/99911122244/registrants')) {
                if (url.includes('next_page_token=p2')) {
                    return new Response(
                        JSON.stringify({ registrants: [{ id: 'reg-2', email: 'manualreg@corp.example', first_name: 'Manual', last_name: 'Reg' }] }),
                        { status: 200 }
                    );
                }
                return new Response(
                    JSON.stringify({ next_page_token: 'p2', registrants: [{ id: 'reg-1', email: 'other@corp.example' }] }),
                    { status: 200 }
                );
            }
            if (url.endsWith('/meetings/99911122244')) {
                return new Response(
                    JSON.stringify({
                        id: 99911122244,
                        type: 2,
                        host_email: 'alice@corp.example',
                        settings: { approval_type: 1, meeting_invitees: [] },
                    }),
                    { status: 200 }
                );
            }
            if (url.includes('/rec/download/vtt-man')) {
                return new Response('WEBVTT\n\n00:00:01.000 --> 00:00:02.500\nAlice: Approved.\n', { status: 200 });
            }
            return new Response('Not found', { status: 404 });
        }) as typeof fetch;

        const zoomManual = new ZoomTranscriptSource();
        const manualRes = await zoomManual.RetrieveAndPersist(
            { ExternalMeetingID: '99911122244' },
            provider,
            manualRegUser,
            { CredentialResolver: resolver, PersistenceStore: store, Retry: { MaxAttempts: 1 } }
        );
        expect(manualRes.Status).toBe('Ready');
    });
});
