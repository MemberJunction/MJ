import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import nunjucks from 'nunjucks';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { IMetadataProvider, UserInfo, WellKnownUserSource } from '@memberjunction/core';
import { EncodeRecordingShard } from '@memberjunction/ai-core-plus';
import {
    BaseNotetaker,
    CreateDefaultNotetakerEnhancementAdapter,
    CreateDefaultNotetakerSttAdapter,
    DEFAULT_NOTETAKER_ENHANCEMENT_PROMPT_NAME,
    IsSilentPcm16Wav,
    NotetakerPolicyError,
    RedactNotetakerEmails,
    RestoreNotetakerEmails,
    RunNotetakerAudioRetentionSweep,
    SplitPcm16WavIntoWindows,
    StandardNotetaker,
} from '../notetaker';
import { AIPromptRunner } from '@memberjunction/ai-prompts';
import { MAX_ASSEMBLY_SHARDS } from '../realtime/realtime-recording-opus-assembly';

const OWNER_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_USER_ID = '22222222-2222-4222-8222-222222222222';
const TYPE_ID = '33333333-3333-4333-8333-333333333333';
const SESSION_ID = '44444444-4444-4444-8444-444444444444';
const TRANSCRIPT_ID = '55555555-5555-4555-8555-555555555555';
const RUN_ID = '66666666-6666-4666-8666-666666666666';
const NOTE_ID = '77777777-7777-4777-8777-777777777777';
const ARTIFACT_ID = '88888888-8888-4888-8888-888888888888';
const ARTIFACT_TYPE_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const SESSION_ENTITY_ID = '99999999-9999-4999-8999-999999999999';

function makePcm16Wav(sampleRate: number, durationSec: number, amplitude: number = 2000): Buffer {
    const sampleCount = Math.floor(sampleRate * durationSec);
    const dataBytes = sampleCount * 2;
    const buf = Buffer.alloc(44 + dataBytes);
    buf.write('RIFF', 0, 'ascii');
    buf.writeUInt32LE(36 + dataBytes, 4);
    buf.write('WAVE', 8, 'ascii');
    buf.write('fmt ', 12, 'ascii');
    buf.writeUInt32LE(16, 16);
    buf.writeUInt16LE(1, 20);
    buf.writeUInt16LE(1, 22);
    buf.writeUInt32LE(sampleRate, 24);
    buf.writeUInt32LE(sampleRate * 2, 28);
    buf.writeUInt16LE(2, 32);
    buf.writeUInt16LE(16, 34);
    buf.write('data', 36, 'ascii');
    buf.writeUInt32LE(dataBytes, 40);
    if (amplitude > 0) {
        for (let i = 0; i < sampleCount; i++) {
            const sample = Math.round(amplitude * Math.sin((2 * Math.PI * 440 * i) / sampleRate));
            buf.writeInt16LE(Math.max(-32768, Math.min(32767, sample)), 44 + i * 2);
        }
    }
    return buf;
}

function makeUser(id: string, name: string): UserInfo {
    return new UserInfo(null, { ID: id, Name: name, Type: 'User', UserRoles: [] });
}

interface FakeEntityRecord {
    ID: string;
    [key: string]: string | number | boolean | Date | null | undefined | object | ((...args: never[]) => unknown);
}

describe('BaseNotetaker & StandardNotetaker (Wave 7 §8)', () => {
    beforeEach(() => {
        vi.restoreAllMocks();
        vi.spyOn(WellKnownUserSource.Instance, 'GetSystemUser').mockResolvedValue(makeUser(OWNER_ID, 'System'));
        vi.spyOn(WellKnownUserSource.Instance, 'IsSystemUser').mockReturnValue(false);
    });

    it('enforces mandatory disclosure and refuses bot-join attempts in StartSession', async () => {
        const provider = { Entities: [], RunView: vi.fn(), GetEntityObject: vi.fn() } as Partial<IMetadataProvider> as IMetadataProvider;
        const notetaker = new StandardNotetaker({ Provider: provider });
        const owner = makeUser(OWNER_ID, 'Alice');

        await expect(
            notetaker.StartSession(
                {
                    BotJoin: true,
                    DisclosureMethod: 'Posted To Meeting',
                    DisclosureNoticeText: 'Recording for private notes.',
                    DisclosurePostedAt: new Date('2026-12-05T10:00:00Z'),
                },
                owner
            )
        ).rejects.toThrow(NotetakerPolicyError);

        await expect(
            notetaker.StartSession(
                {
                    DisclosureMethod: 'Posted To Meeting',
                    DisclosureNoticeText: '   ',
                    DisclosurePostedAt: new Date('2026-12-05T10:00:00Z'),
                },
                owner
            )
        ).rejects.toMatchObject({ Code: 'DISCLOSURE_REQUIRED' });
    });

    it('runs end-to-end dual-track capture, deterministic Mic->Owner attribution, immediate shard purge, immutable scratchpad enhancement with email redaction, and MJ Doc publishing', async () => {
        const tables = new Map<string, FakeEntityRecord[]>();
        const getTable = (name: string): FakeEntityRecord[] => {
            const list = tables.get(name) ?? [];
            tables.set(name, list);
            return list;
        };

        getTable('MJ: Notetaker Types').push({
            ID: TYPE_ID,
            Code: 'Standard',
            Name: 'Standard Notetaker',
            DriverClass: 'StandardNotetaker',
            EnhancementPromptID: null,
            DefaultConfigurationObject: { redactEmailAddresses: true },
        });
        getTable('MJ: Artifact Types').push({
            ID: ARTIFACT_TYPE_ID,
            Name: 'Markdown',
        });

        let idSeq = 1;
        const nextId = (entityName: string): string => {
            if (entityName === 'MJ: Notetaker Sessions') return SESSION_ID;
            if (entityName === 'MJ: Transcripts') return TRANSCRIPT_ID;
            if (entityName === 'MJ: Transcription Runs') return RUN_ID;
            if (entityName === 'MJ: Notetaker Notes') return NOTE_ID;
            if (entityName === 'MJ: Artifacts') return ARTIFACT_ID;
            idSeq += 1;
            return `aaaaaaaa-aaaa-4aaa-8aaa-${String(idSeq).padStart(12, '0')}`;
        };

        const createEntityHandle = (entityName: string, initial?: FakeEntityRecord): FakeEntityRecord => {
            const rec: FakeEntityRecord = initial ?? { ID: '' };
            const handle: FakeEntityRecord = {
                ...rec,
                get ScratchpadAnchorsJSONObject() {
                    const raw = handle['ScratchpadAnchorsJSON'];
                    if (typeof raw === 'string' && raw.length > 0) {
                        return JSON.parse(raw) as object;
                    }
                    return null;
                },
                Load: vi.fn(async (id: string) => {
                    const found = getTable(entityName).find((r) => r.ID.toLowerCase() === id.toLowerCase());
                    if (!found) return false;
                    Object.assign(handle, found);
                    return true;
                }),
                Save: vi.fn(async () => {
                    const table = getTable(entityName);
                    if (!handle.ID) {
                        handle.ID = nextId(entityName);
                    }
                    const snapshot: FakeEntityRecord = { ID: handle.ID };
                    for (const [k, v] of Object.entries(handle)) {
                        if (typeof v !== 'function' && k !== 'ScratchpadAnchorsJSONObject') {
                            snapshot[k] = v;
                        }
                    }
                    const idx = table.findIndex((r) => r.ID.toLowerCase() === snapshot.ID.toLowerCase());
                    if (idx >= 0) {
                        table[idx] = snapshot;
                    } else {
                        table.push(snapshot);
                    }
                    return true;
                }),
                Delete: vi.fn(async () => {
                    const table = getTable(entityName);
                    const idx = table.findIndex((r) => r.ID.toLowerCase() === handle.ID.toLowerCase());
                    if (idx >= 0) table.splice(idx, 1);
                    return true;
                }),
            };
            return handle;
        };

        const provider = {
            Entities: [{ ID: SESSION_ENTITY_ID, Name: 'MJ: Notetaker Sessions' }],
            GetEntityObject: vi.fn(async (entityName: string) => createEntityHandle(entityName)),
            RunView: vi.fn(async (params: { EntityName: string; ExtraFilter?: string; ResultType?: string }) => {
                const table = getTable(params.EntityName);
                let rows = [...table];
                const filter = params.ExtraFilter ?? '';
                if (params.EntityName === 'MJ: Notetaker Recording Shards') {
                    const chMatch = /AudioChannel = '([^']+)'/.exec(filter);
                    const idxMatch = /ShardIndex = (\d+)/.exec(filter);
                    rows = rows.filter(
                        (r) =>
                            (!chMatch || r['AudioChannel'] === chMatch[1]) &&
                            (!idxMatch || Number(r['ShardIndex']) === Number(idxMatch[1]))
                    );
                }
                if (params.EntityName === 'MJ: Artifact Versions' && filter.includes('ArtifactID =')) {
                    const artMatch = /ArtifactID = '([^']+)'/.exec(filter);
                    rows = rows
                        .filter((r) => !artMatch || String(r['ArtifactID']).toLowerCase() === artMatch[1].toLowerCase())
                        .sort((a, b) => Number(b['VersionNumber']) - Number(a['VersionNumber']));
                }
                if (params.EntityName === 'MJ: Transcription Runs' && filter.includes('TranscriptID =')) {
                    const trMatch = /TranscriptID = '([^']+)'/.exec(filter);
                    rows = rows
                        .filter((r) => !trMatch || String(r['TranscriptID']).toLowerCase() === trMatch[1].toLowerCase())
                        .sort((a, b) => Number(b['RunNumber']) - Number(a['RunNumber']));
                }
                const results =
                    params.ResultType === 'entity_object'
                        ? rows.map((r) => createEntityHandle(params.EntityName, r))
                        : rows;
                return { Success: true, Results: results };
            }),
        } as Partial<IMetadataProvider> as IMetadataProvider;

        const sttMock = {
            TranscribeAudio: vi.fn(async (params: { FileName: string }) => {
                if (params.FileName.includes('-mic.wav')) {
                    return {
                        Success: true,
                        Transcript: 'Let us ship Wave 7 today, email alice@example.com.',
                        DurationSeconds: 5,
                        Segments: [
                            {
                                StartMs: 500,
                                EndMs: 4500,
                                Text: 'Let us ship Wave 7 today, email alice@example.com.',
                                IsFinal: true,
                            },
                        ],
                        DiarizationMethod: 'None' as const,
                    };
                }
                return {
                    Success: true,
                    Transcript: 'Sounds good from my side.',
                    DurationSeconds: 5,
                    Segments: [
                        {
                            StartMs: 5000,
                            EndMs: 8000,
                            SpeakerKey: 'SPEAKER_01',
                            Text: 'Sounds good from my side.',
                            IsFinal: true,
                        },
                    ],
                    DiarizationMethod: 'CloudDiarization' as const,
                };
            }),
        };

        let receivedRedactedTranscript = '';
        const enhancerMock = {
            EnhanceNotes: vi.fn(async (params: { TranscriptChunks: ReadonlyArray<string>; ScratchpadMarkdown: string }) => {
                receivedRedactedTranscript = params.TranscriptChunks.join('\n');
                const tokenMatch = /\[REDACTED_EMAIL_\d+\]/.exec(receivedRedactedTranscript);
                return {
                    Success: true,
                    MarkdownBody: `## Summary\nAction: email ${tokenMatch ? tokenMatch[0] : 'MISSING'} based on scratchpad: ${params.ScratchpadMarkdown}`,
                    AIPromptRunID: null,
                };
            }),
        };

        const notetaker = new StandardNotetaker({
            Provider: provider,
            SpeechToText: sttMock,
            Enhancer: enhancerMock,
            DecodeChannelShards: async () => ({ Wav: makePcm16Wav(16_000, 1), DurationMs: 8_500 }),
            Now: () => new Date('2026-12-05T10:15:00Z'),
        });

        const owner = makeUser(OWNER_ID, 'Alice Owner');
        const other = makeUser(OTHER_USER_ID, 'Bob Outsider');

        // 1. Start session with mandatory disclosure & default 'Delete After Transcription'
        const session = await notetaker.StartSession(
            {
                Title: 'Q4 Launch Sync',
                DisclosureMethod: 'Posted To Meeting',
                DisclosureNoticeText: 'Taking notes for Q4 Launch Sync.',
                DisclosurePostedAt: new Date('2026-12-05T10:00:00Z'),
                Participants: [
                    { DisplayName: 'Remote Carol', Email: 'carol@example.com', Role: 'Attendee', CanRead: true },
                ],
            },
            owner
        );
        expect(session.ID).toBe(SESSION_ID);
        expect(session.AudioRetentionPolicy).toBe('Delete After Transcription');
        expect(session.VisibilityScope).toBe('Private');

        // 2. Append live human scratchpad anchor
        const anchor = await notetaker.AppendScratchpadAnchor(
            { SessionID: session.ID, NoteLine: '- Key decision: ship Wave 7 today', RecordingOffsetMs: 2_000 },
            owner
        );
        expect(anchor.timestampMs).toBe(2_000);

        // 3. Ingest dual-track MJOPUS1 shards (Mic + System), verify SHA-256 idempotency + non-owner refusal
        const micShardBytes = EncodeRecordingShard({
            ShardIndex: 0,
            StartSample: 0,
            SampleCount: 960,
            PacketCount: 1,
            Packets: [new Uint8Array([1, 2, 3, 4])],
        });
        const sysShardBytes = EncodeRecordingShard({
            ShardIndex: 0,
            StartSample: 0,
            SampleCount: 960,
            PacketCount: 1,
            Packets: [new Uint8Array([5, 6, 7, 8])],
        });

        await expect(
            notetaker.IngestShard(
                { SessionID: session.ID, AudioChannel: 'Mic', ShardBytes: micShardBytes, RecordedAt: new Date('2026-12-05T10:01:00Z') },
                other
            )
        ).rejects.toMatchObject({ Code: 'UNAUTHORIZED' });

        const ing1 = await notetaker.IngestShard(
            { SessionID: session.ID, AudioChannel: 'Mic', ShardBytes: micShardBytes, RecordedAt: new Date('2026-12-05T10:01:00Z') },
            owner
        );
        expect(ing1.Deduplicated).toBe(false);

        const ingDup = await notetaker.IngestShard(
            { SessionID: session.ID, AudioChannel: 'Mic', ShardBytes: micShardBytes, RecordedAt: new Date('2026-12-05T10:01:00Z') },
            owner
        );
        expect(ingDup.Deduplicated).toBe(true);

        await notetaker.IngestShard(
            { SessionID: session.ID, AudioChannel: 'System', ShardBytes: sysShardBytes, RecordedAt: new Date('2026-12-05T10:01:00Z') },
            owner
        );
        expect(getTable('MJ: Notetaker Recording Shards')).toHaveLength(2);

        // 4. Finalize & transcribe: Mic deterministically maps SpeakerUserID=OWNER_ID, shards purged immediately, AudioFileID=null
        const fin = await notetaker.FinalizeAndTranscribe(session.ID, owner);
        expect(fin.DiarizationMethod).toBe('DualTrack');
        expect(fin.SegmentCount).toBe(2);
        expect(fin.ShardsPurgedCount).toBe(2);
        expect(fin.AudioFileID).toBeNull();
        expect(getTable('MJ: Notetaker Recording Shards')).toHaveLength(0);

        const savedSegs = getTable('MJ: Transcript Segments');
        expect(savedSegs[0]['AudioChannel']).toBe('Mic');
        expect(savedSegs[0]['SpeakerUserID']).toBe(OWNER_ID);
        expect(savedSegs[0]['SpeakerKey']).toBe('MIC_OWNER');
        expect(savedSegs[1]['AudioChannel']).toBe('System');
        expect(savedSegs[1]['SpeakerKey']).toBe('SPEAKER_01');

        // 5. Enhance notes: email redacted before LLM and restored after; ScratchpadMarkdown strictly immutable
        const noteRes = await notetaker.GenerateEnhancedNotes({ SessionID: session.ID }, owner);
        expect(receivedRedactedTranscript).not.toContain('alice@example.com');
        expect(receivedRedactedTranscript).toMatch(/\[REDACTED_EMAIL_\d+\]/);
        expect(noteRes.MarkdownBody).toContain('alice@example.com');
        expect(noteRes.ScratchpadPreserved).toBe(true);
        expect(noteRes.Citations).toHaveLength(1);
        expect(getTable('MJ: Notetaker Sessions')[0]['ScratchpadMarkdown']).toBe('- Key decision: ship Wave 7 today');

        // 6. Publish note to MJ Doc artifact delegated to MJ: Notetaker Sessions (ADV-2: TypeID populated & republish increments VersionNumber)
        const pub = await notetaker.PublishNoteToArtifact(noteRes.NoteID, owner);
        expect(pub.ArtifactID).toBe(ARTIFACT_ID);
        expect(pub.DelegateEntityID).toBe(SESSION_ENTITY_ID);
        expect(pub.DelegateRecordID).toBe(SESSION_ID);
        expect(getTable('MJ: Artifacts')[0]['TypeID']).toBe(ARTIFACT_TYPE_ID);
        expect(getTable('MJ: Artifact Versions')[0]['VersionNumber']).toBe(1);

        const repub = await notetaker.PublishNoteToArtifact(noteRes.NoteID, owner);
        expect(repub.ArtifactID).toBe(ARTIFACT_ID);
        expect(getTable('MJ: Artifact Versions').map((v) => v['VersionNumber'])).toEqual([1, 2]);

        // 7. ADV-5: calling FinalizeAndTranscribe on a Completed session rejects with INVALID_STATE without corrupting status to Failed
        await expect(notetaker.FinalizeAndTranscribe(session.ID, owner)).rejects.toMatchObject({ Code: 'INVALID_STATE' });
        expect(getTable('MJ: Notetaker Sessions')[0]['Status']).toBe('Completed');
    });

    it('ADV-1: refuses silent truncation and preserves shards when a channel exceeds MAX_ASSEMBLY_SHARDS', async () => {
        const overflowShards = Array.from({ length: MAX_ASSEMBLY_SHARDS + 1 }, (_, i) => ({
            ID: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`,
            NotetakerSessionID: SESSION_ID,
            AudioChannel: 'Mic',
            ShardIndex: i,
            Data: 'AAAA',
            Delete: vi.fn().mockResolvedValue(true),
        }));
        const sessionObj: FakeEntityRecord = {
            ID: SESSION_ID,
            OwnerUserID: OWNER_ID,
            Status: 'Recording',
            AudioRetentionPolicy: 'Delete After Transcription',
            ShardsPurgedAt: null,
            ErrorMessage: null,
            Load: vi.fn().mockResolvedValue(true),
            Save: vi.fn().mockResolvedValue(true),
        };
        const provider = {
            Entities: [{ ID: SESSION_ENTITY_ID, Name: 'MJ: Notetaker Sessions' }],
            GetEntityObject: vi.fn(async () => sessionObj),
            RunView: vi.fn(async (params: { EntityName: string; ExtraFilter?: string }) => {
                if (params.EntityName === 'MJ: Notetaker Recording Shards') {
                    if (params.ExtraFilter?.includes("AudioChannel = 'Mic'")) {
                        return { Success: true, Results: overflowShards };
                    }
                    return { Success: true, Results: [] };
                }
                return { Success: true, Results: [] };
            }),
        } as Partial<IMetadataProvider> as IMetadataProvider;

        const notetaker = new StandardNotetaker({ Provider: provider });
        await expect(notetaker.FinalizeAndTranscribe(SESSION_ID, makeUser(OWNER_ID, 'Alice'))).rejects.toThrow(
            /exceeds MAX_ASSEMBLY_SHARDS/i
        );
        expect(sessionObj['ShardsPurgedAt']).toBeNull();
        expect(sessionObj['Status']).toBe('Failed');
    });

    it('ADV-3: SplitPcm16WavIntoWindows downsamples 48 kHz WAVs and splits large recordings into <=20 MiB windows with exact offsets', () => {
        // 30-second 48 kHz mono PCM16 WAV = 2,880,044 bytes -> downsampled 16 kHz = 960,044 bytes
        const wav48k = makePcm16Wav(48_000, 30);
        // Use a small maxWindowBytes (400 KB) to exercise multi-window splitting deterministically
        const windows = SplitPcm16WavIntoWindows(wav48k, 400_000);
        expect(windows.length).toBeGreaterThanOrEqual(3);
        expect(windows[0].StartOffsetMs).toBe(0);
        for (let i = 1; i < windows.length; i++) {
            expect(windows[i].StartOffsetMs).toBeGreaterThan(windows[i - 1].StartOffsetMs);
            expect(windows[i].WavBytes.byteLength).toBeLessThanOrEqual(400_000);
        }
        // Verify final window sample rate header is 16 kHz
        expect(windows[0].WavBytes.readUInt32LE(24)).toBe(16_000);
    });

    it('ADV-4: RunNotetakerAudioRetentionSweep / PurgeSessionRecordingShards refuses to stamp ShardsPurgedAt when any Delete() fails', async () => {
        const failedShard = {
            ID: 'shard-fail',
            NotetakerSessionID: SESSION_ID,
            Delete: vi.fn().mockResolvedValue(false),
        };
        const sessionObj = {
            ID: SESSION_ID,
            Status: 'Failed',
            ShardsPurgedAt: null,
            FailedShardsRetainUntil: new Date('2026-12-01T00:00:00Z'),
            Save: vi.fn().mockResolvedValue(true),
        };
        const provider = {
            GetEntityObject: vi.fn(),
            RunView: vi.fn(async (params: { EntityName: string; ExtraFilter?: string }) => {
                if (params.EntityName === 'MJ: Notetaker Sessions' && params.ExtraFilter?.includes("Status = 'Failed'")) {
                    return { Success: true, Results: [sessionObj] };
                }
                if (params.EntityName === 'MJ: Notetaker Recording Shards') {
                    return { Success: true, Results: [failedShard] };
                }
                return { Success: true, Results: [] };
            }),
        } as Partial<IMetadataProvider> as IMetadataProvider;

        const sweep = await RunNotetakerAudioRetentionSweep(makeUser(OWNER_ID, 'System'), {
            Provider: provider,
            Now: new Date('2026-12-05T10:00:00Z'),
        });
        expect(sweep.Failures.length).toBe(1);
        expect(sessionObj.ShardsPurgedAt).toBeNull();
        // Pre-purge CAS lock save ran once (with ShardsPurgedAt still null); PurgeSessionRecordingShards never saved after Delete() failed.
        expect(sessionObj.Save).toHaveBeenCalledTimes(1);
    });

    it('ADV-6: CreateDefaultNotetakerEnhancementAdapter executes AIPromptRunner with redacted transcript and fails when prompt is unconfigured', async () => {
        const execSpy = vi.spyOn(AIPromptRunner.prototype, 'ExecutePrompt').mockResolvedValue({
            success: true,
            rawResult: '## Enhanced Notes\nEmail [REDACTED_EMAIL_1]',
            promptRun: { ID: 'prompt-run-123' },
        } as Awaited<ReturnType<AIPromptRunner['ExecutePrompt']>>);

        const promptObj = { ID: 'prompt-1', Load: vi.fn().mockResolvedValue(true) };
        const provider = {
            GetEntityObject: vi.fn().mockResolvedValue(promptObj),
        } as Partial<IMetadataProvider> as IMetadataProvider;
        const adapter = CreateDefaultNotetakerEnhancementAdapter(provider);

        // Fails explicitly when EnhancementPromptID is null
        const unconfigured = await adapter.EnhanceNotes({
            SessionTitle: 'Sync',
            TemplateName: null,
            TemplateSectionsMarkdown: '',
            TemplatePromptInstructions: null,
            EnhancementPromptID: null,
            TranscriptChunks: ['Hello [REDACTED_EMAIL_1]'],
            ScratchpadMarkdown: '- Note',
            ScratchpadAnchors: [],
            DomainContext: {},
            ContextUser: makeUser(OWNER_ID, 'Alice'),
        });
        expect(unconfigured.Success).toBe(false);
        expect(unconfigured.ErrorMessage).toMatch(/EnhancementPromptID/);

        // Executes AIPromptRunner when prompt ID is configured
        const configured = await adapter.EnhanceNotes({
            SessionTitle: 'Sync',
            TemplateName: 'Default',
            TemplateSectionsMarkdown: '',
            TemplatePromptInstructions: null,
            EnhancementPromptID: 'prompt-1',
            TranscriptChunks: ['Hello [REDACTED_EMAIL_1]'],
            ScratchpadMarkdown: '- Note',
            ScratchpadAnchors: [],
            DomainContext: {},
            ContextUser: makeUser(OWNER_ID, 'Alice'),
        });
        expect(configured.Success).toBe(true);
        expect(configured.AIPromptRunID).toBe('prompt-run-123');
        expect(configured.MarkdownBody).toContain('[REDACTED_EMAIL_1]');
        expect(execSpy).toHaveBeenCalledTimes(1);
        expect(CreateDefaultNotetakerSttAdapter).toBeTypeOf('function');
    });

    it('RedactNotetakerEmails and RestoreNotetakerEmails round-trip consistently', () => {
        const { Redacted, TokenToEmail } = RedactNotetakerEmails('Contact a@b.com and c@d.org (cc a@b.com).');
        expect(Redacted).toBe('Contact [REDACTED_EMAIL_1] and [REDACTED_EMAIL_2] (cc [REDACTED_EMAIL_1]).');
        expect(RestoreNotetakerEmails(Redacted, TokenToEmail)).toBe('Contact a@b.com and c@d.org (cc a@b.com).');
    });

    it('RunNotetakerAudioRetentionSweep purges expired retained audio files and clears AudioFileID', async () => {
        const deletedBlobs: string[] = [];
        const sessionObj = {
            ID: SESSION_ID,
            AudioFileID: 'file-1',
            AudioRetentionPolicy: 'Retain Temporarily',
            AudioDeleteAfterAt: new Date('2026-12-01T00:00:00Z'),
            Save: vi.fn().mockResolvedValue(true),
        };
        const fileObj = {
            ID: 'file-1',
            ProviderKey: 'notetaker/s1/audio.wav',
            Load: vi.fn().mockResolvedValue(true),
            Delete: vi.fn().mockResolvedValue(true),
        };
        const provider = {
            GetEntityObject: vi.fn().mockResolvedValue(fileObj),
            RunView: vi.fn(async (params: { ExtraFilter?: string }) => {
                if (params.ExtraFilter?.includes('AudioFileID IS NOT NULL')) {
                    return { Success: true, Results: [sessionObj] };
                }
                return { Success: true, Results: [] };
            }),
        } as Partial<IMetadataProvider> as IMetadataProvider;

        const sweep = await RunNotetakerAudioRetentionSweep(makeUser(OWNER_ID, 'System'), {
            Provider: provider,
            Now: new Date('2026-12-05T10:00:00Z'),
            DeleteStorageBlob: async (f) => {
                deletedBlobs.push(f.ProviderKey);
            },
        });
        expect(sweep.Failures).toEqual([]);
        expect(sweep.RetainedAudioFilesDeleted).toBe(1);
        expect(deletedBlobs).toEqual(['notetaker/s1/audio.wav']);
        expect(sessionObj.AudioFileID).toBeNull();
        expect(fileObj.Delete).toHaveBeenCalledTimes(1);
    });

    it('F26: bounds DisclosurePostedAt and shard RecordedAt against server time and labels local Whisper STT runs as LocalServer even without diarization', async () => {
        const provider = {
            Entities: [{ ID: SESSION_ENTITY_ID, Name: 'MJ: Notetaker Sessions' }],
            GetEntityObject: vi.fn(async () => ({
                ID: SESSION_ID,
                OwnerUserID: OWNER_ID,
                Status: 'Recording',
                DisclosureMethod: 'Posted To Meeting',
                DisclosurePostedAt: new Date('2026-12-05T10:00:00Z'),
                Load: vi.fn().mockResolvedValue(true),
                Save: vi.fn().mockResolvedValue(true),
            })),
            RunView: vi.fn(async () => ({
                Success: true,
                Results: [
                    {
                        ID: TYPE_ID,
                        Code: 'Standard',
                        Name: 'Standard Notetaker',
                        DriverClass: 'StandardNotetaker',
                        EnhancementPromptID: null,
                        DefaultConfigurationObject: null,
                    },
                ],
            })),
        } as Partial<IMetadataProvider> as IMetadataProvider;

        const serverNow = new Date('2026-12-05T10:15:00Z');
        const notetaker = new StandardNotetaker({
            Provider: provider,
            Now: () => serverNow,
        });
        const owner = makeUser(OWNER_ID, 'Alice');

        // Future-dated DisclosurePostedAt (+2 hours) must be refused
        await expect(
            notetaker.StartSession(
                {
                    DisclosureMethod: 'Posted To Meeting',
                    DisclosureNoticeText: 'Recording started.',
                    DisclosurePostedAt: new Date('2026-12-05T12:15:00Z'),
                },
                owner
            )
        ).rejects.toMatchObject({ Code: 'DISCLOSURE_REQUIRED' });

        // Far-past backdated DisclosurePostedAt (1970) must be refused
        await expect(
            notetaker.StartSession(
                {
                    DisclosureMethod: 'Posted To Meeting',
                    DisclosureNoticeText: 'Recording started.',
                    DisclosurePostedAt: new Date('1970-01-01T00:00:00Z'),
                },
                owner
            )
        ).rejects.toMatchObject({ Code: 'DISCLOSURE_REQUIRED' });

        // Future-dated shard RecordedAt (+2 hours) must be refused
        const shardBytes = EncodeRecordingShard({
            ShardIndex: 0,
            StartSample: 0,
            SampleCount: 960,
            PacketCount: 1,
            Packets: [new Uint8Array([1, 2, 3, 4])],
        });
        await expect(
            notetaker.IngestShard(
                {
                    SessionID: SESSION_ID,
                    AudioChannel: 'Mic',
                    ShardBytes: shardBytes,
                    RecordedAt: new Date('2026-12-05T12:15:00Z'),
                },
                owner
            )
        ).rejects.toMatchObject({ Code: 'DISCLOSURE_REQUIRED' });

        // CreateDefaultNotetakerSttAdapter must label LocalWhisperSpeechToText runs as LocalServer even when DiarizationMethod is 'None'
        const localSttAdapter = CreateDefaultNotetakerSttAdapter(() => ({
            RunSpeechToText: vi.fn(async () => ({
                Success: true,
                Transcript: 'Local mic transcript',
                DurationSeconds: 2,
                DiarizationMethod: 'None' as const,
                DriverClass: 'LocalWhisperSpeechToText',
                ExecutionTimeMS: 12,
                SpeechResult: {
                    success: true,
                    content: 'Local mic transcript',
                    DiarizationMethod: 'None' as const,
                    ExecutionLocation: 'Local',
                },
            })),
        }));
        const sttRes = await localSttAdapter.TranscribeAudio({
            AudioData: makePcm16Wav(16_000, 1),
            FileName: 'mic.wav',
            Diarize: false,
            ContextUser: owner,
        });
        expect(sttRes.Success).toBe(true);
        expect(sttRes.ExecutionLocation).toBe('LocalServer');
    });

    it('ADV-5: racing FinalizeAndTranscribe (Recording, retry-from-Failed, stale Transcribing reclaim) & GenerateEnhancedNotes use real three-way conflict semantics so exactly one caller wins', async () => {
        // Real MJCore DetectFieldConcurrencyConflicts three-way rule: conflict ONLY when stored !== baseline AND stored !== newValue
        const runThreeWayRace = async (initialState: {
            Status: string;
            EndedAt: Date | null;
            ConfigurationJSON: string | null;
            __mj_UpdatedAt: Date;
        }) => {
            const dbRow: Record<string, unknown> = {
                ID: SESSION_ID,
                OwnerUserID: OWNER_ID,
                AudioRetentionPolicy: 'Delete After Transcription',
                TranscriptID: null,
                ShardsPurgedAt: null,
                ...initialState,
            };
            const makeSessionHandle = () => {
                const h: FakeEntityRecord = {
                    ...dbRow,
                    Load: vi.fn(async () => {
                        Object.assign(h, dbRow);
                        return true;
                    }),
                    Save: vi.fn(async (opts?: { ConcurrencyCheck?: string; ConcurrencyBaseline?: Record<string, unknown> }) => {
                        if (opts?.ConcurrencyCheck === 'enforce' && opts.ConcurrencyBaseline) {
                            for (const [field, baseline] of Object.entries(opts.ConcurrencyBaseline)) {
                                const stored = dbRow[field] ?? null;
                                const nextVal = h[field] ?? null;
                                // Real three-way conflict check: rejects ONLY if stored !== baseline AND stored !== newValue
                                if (stored !== (baseline ?? null) && stored !== nextVal) {
                                    return false;
                                }
                            }
                        }
                        for (const [k, v] of Object.entries(h)) {
                            if (typeof v !== 'function') dbRow[k] = v;
                        }
                        return true;
                    }),
                };
                return h;
            };

            let sttCalls = 0;
            const provider = {
                Entities: [{ ID: SESSION_ENTITY_ID, Name: 'MJ: Notetaker Sessions' }],
                GetEntityObject: vi.fn(async (entityName: string) => {
                    if (entityName === 'MJ: Notetaker Sessions') return makeSessionHandle();
                    return {
                        ID: entityName === 'MJ: Transcripts' ? TRANSCRIPT_ID : RUN_ID,
                        Load: vi.fn().mockResolvedValue(true),
                        Save: vi.fn().mockResolvedValue(true),
                        Delete: vi.fn().mockResolvedValue(true),
                    };
                }),
                RunView: vi.fn(async (params: { EntityName: string; ExtraFilter?: string }) => {
                    if (params.EntityName === 'MJ: Notetaker Recording Shards' && params.ExtraFilter?.includes("AudioChannel = 'Mic'")) {
                        return {
                            Success: true,
                            Results: [{ ID: 'sh-1', AudioChannel: 'Mic', ShardIndex: 0, Data: 'AAAA', Delete: vi.fn().mockResolvedValue(true) }],
                        };
                    }
                    return { Success: true, Results: [] };
                }),
            } as Partial<IMetadataProvider> as IMetadataProvider;

            const fixedNow = new Date('2026-12-05T15:00:00Z');
            const notetaker = new StandardNotetaker({
                Provider: provider,
                Now: () => fixedNow,
                DecodeChannelShards: async () => ({ Wav: makePcm16Wav(16_000, 1), DurationMs: 1_000 }),
                SpeechToText: {
                    TranscribeAudio: async () => {
                        sttCalls += 1;
                        return { Success: true, Transcript: 'Hi', Segments: [{ StartMs: 0, EndMs: 500, Text: 'Hi', IsFinal: true }] };
                    },
                },
            });

            const owner = makeUser(OWNER_ID, 'Alice');
            const [r1, r2] = await Promise.allSettled([
                notetaker.FinalizeAndTranscribe(SESSION_ID, owner),
                notetaker.FinalizeAndTranscribe(SESSION_ID, owner),
            ]);
            const fulfilled = [r1, r2].filter((r) => r.status === 'fulfilled');
            const rejected = [r1, r2].filter((r) => r.status === 'rejected');
            expect(fulfilled).toHaveLength(1);
            expect(rejected).toHaveLength(1);
            expect((rejected[0] as PromiseRejectedResult).reason).toMatchObject({ Code: 'INVALID_STATE' });
            expect(sttCalls).toBe(1);
            expect(dbRow['Status']).toBe('Enhancing');
            expect(dbRow['ConfigurationJSON']).toBeNull();
        };

        // 1) First finalize from Recording (same millisecond clock — proves EndedAt tie cannot defeat lease token!)
        await runThreeWayRace({
            Status: 'Recording',
            EndedAt: null,
            ConfigurationJSON: null,
            __mj_UpdatedAt: new Date('2026-12-05T14:55:00Z'),
        });
        // 2) Retry from Failed (EndedAt already set — Status is identical on both racers!)
        await runThreeWayRace({
            Status: 'Failed',
            EndedAt: new Date('2026-12-05T14:50:00Z'),
            ConfigurationJSON: null,
            __mj_UpdatedAt: new Date('2026-12-05T14:55:00Z'),
        });
        // 3) Stale Transcribing reclaim (>2h old — proves Save writes new unique token & is NOT a no-op!)
        await runThreeWayRace({
            Status: 'Transcribing',
            EndedAt: new Date('2026-12-05T12:00:00Z'),
            ConfigurationJSON: JSON.stringify({
                _lease: { token: 'old-crashed-worker', phase: 'Transcribing', claimedAt: '2026-12-05T12:00:00Z', heartbeatAt: '2026-12-05T12:00:00Z' },
            }),
            __mj_UpdatedAt: new Date('2026-12-05T12:00:00Z'),
        });

        // 4) ADV-5 & ADV-22: Concurrent GenerateEnhancedNotes on a Failed session with Ready transcript — recovers cleanly & exactly 1 wins!
        const enhDb: Record<string, unknown> = {
            ID: SESSION_ID,
            OwnerUserID: OWNER_ID,
            Status: 'Failed',
            TranscriptID: TRANSCRIPT_ID,
            NotetakerTypeID: TYPE_ID,
            ScratchpadMarkdown: '- human note',
            ConfigurationJSON: null,
        };
        let enhanceCalls = 0;
        const enhProvider = {
            Entities: [{ ID: SESSION_ENTITY_ID, Name: 'MJ: Notetaker Sessions' }],
            GetEntityObject: vi.fn(async (entityName: string) => {
                if (entityName === 'MJ: Notetaker Sessions') {
                    const h: FakeEntityRecord = {
                        ...enhDb,
                        Load: vi.fn(async () => {
                            Object.assign(h, enhDb);
                            return true;
                        }),
                        Save: vi.fn(async (opts?: { ConcurrencyCheck?: string; ConcurrencyBaseline?: Record<string, unknown> }) => {
                            if (opts?.ConcurrencyCheck === 'enforce' && opts.ConcurrencyBaseline) {
                                for (const [field, baseline] of Object.entries(opts.ConcurrencyBaseline)) {
                                    const stored = enhDb[field] ?? null;
                                    const nextVal = h[field] ?? null;
                                    if (stored !== (baseline ?? null) && stored !== nextVal) {
                                        return false;
                                    }
                                }
                            }
                            for (const [k, v] of Object.entries(h)) {
                                if (typeof v !== 'function') enhDb[k] = v;
                            }
                            return true;
                        }),
                    };
                    return h;
                }
                if (entityName === 'MJ: Transcripts') {
                    return { ID: TRANSCRIPT_ID, Status: 'Ready', ActiveTranscriptionRunID: RUN_ID, Load: vi.fn().mockResolvedValue(true) };
                }
                return { ID: NOTE_ID, Save: vi.fn().mockResolvedValue(true) };
            }),
            RunView: vi.fn(async (params: { EntityName: string }) => {
                if (params.EntityName === 'MJ: Notetaker Types') {
                    return { Success: true, Results: [{ ID: TYPE_ID, Code: 'Standard', Name: 'Standard', DriverClass: 'StandardNotetaker', EnhancementPromptID: null }] };
                }
                if (params.EntityName === 'MJ: Transcript Segments') {
                    return { Success: true, Results: [{ ID: 's1', Sequence: 0, StartMs: 0, EndMs: 500, AudioChannel: 'Mic', SpeakerKey: 'MIC_OWNER', SpeakerLabel: 'Alice', Text: 'Ship it.' }] };
                }
                return { Success: true, Results: [] };
            }),
        } as Partial<IMetadataProvider> as IMetadataProvider;

        const enhNotetaker = new StandardNotetaker({
            Provider: enhProvider,
            Enhancer: {
                EnhanceNotes: async () => {
                    enhanceCalls += 1;
                    return { Success: true, MarkdownBody: '## Notes\nShipped.', AIPromptRunID: null };
                },
            },
        });
        const [e1, e2] = await Promise.allSettled([
            enhNotetaker.GenerateEnhancedNotes({ SessionID: SESSION_ID }, makeUser(OWNER_ID, 'Alice')),
            enhNotetaker.GenerateEnhancedNotes({ SessionID: SESSION_ID }, makeUser(OWNER_ID, 'Alice')),
        ]);
        expect([e1, e2].filter((r) => r.status === 'fulfilled')).toHaveLength(1);
        expect([e1, e2].filter((r) => r.status === 'rejected')).toHaveLength(1);
        expect(enhanceCalls).toBe(1);
        expect(enhDb['Status']).toBe('Completed');
    });

    it('ADV-5 & ADV-16: retry from Failed increments RunNumber & clears ErrorMessage; post-commit purge/hook failures keep Status=Enhancing', async () => {
        const storedSession: FakeEntityRecord = {
            ID: SESSION_ID,
            OwnerUserID: OWNER_ID,
            Status: 'Failed',
            ErrorMessage: 'Prior transient STT error',
            FailedShardRetentionUntil: new Date('2026-12-06T00:00:00Z'),
            TranscriptID: TRANSCRIPT_ID,
            ShardsPurgedAt: null,
            AudioRetentionPolicy: 'Delete After Transcription',
        };
        const savedRunNumbers: number[] = [];
        const provider = {
            Entities: [{ ID: SESSION_ENTITY_ID, Name: 'MJ: Notetaker Sessions' }],
            GetEntityObject: vi.fn(async (entityName: string) => {
                if (entityName === 'MJ: Notetaker Sessions') {
                    const h: FakeEntityRecord = {
                        ...storedSession,
                        Load: vi.fn(async () => {
                            Object.assign(h, storedSession);
                            return true;
                        }),
                        Save: vi.fn(async () => {
                            for (const [k, v] of Object.entries(h)) {
                                if (typeof v !== 'function') storedSession[k] = v;
                            }
                            return true;
                        }),
                    };
                    return h;
                }
                if (entityName === 'MJ: Transcripts') {
                    return {
                        ID: TRANSCRIPT_ID,
                        Status: 'Failed',
                        Load: vi.fn().mockResolvedValue(true),
                        Save: vi.fn().mockResolvedValue(true),
                    };
                }
                const rec: FakeEntityRecord = {
                    ID: entityName === 'MJ: Transcription Runs' ? RUN_ID : 'seg-1',
                    Save: vi.fn(async () => {
                        if (entityName === 'MJ: Transcription Runs' && typeof rec['RunNumber'] === 'number') {
                            savedRunNumbers.push(rec['RunNumber']);
                        }
                        return true;
                    }),
                };
                return rec;
            }),
            RunView: vi.fn(async (params: { EntityName: string; ExtraFilter?: string }) => {
                if (params.EntityName === 'MJ: Transcription Runs') {
                    return { Success: true, Results: [{ RunNumber: 1 }] };
                }
                if (params.EntityName === 'MJ: Notetaker Recording Shards') {
                    if (params.ExtraFilter?.includes("AudioChannel = 'Mic'") || !params.ExtraFilter?.includes('AudioChannel')) {
                        // Simulate purge failure AFTER commit: Delete() returns false!
                        return {
                            Success: true,
                            Results: [{ ID: 'sh-retry', AudioChannel: 'Mic', ShardIndex: 0, Data: 'AAAA', Delete: vi.fn().mockResolvedValue(false) }],
                        };
                    }
                    return { Success: true, Results: [] };
                }
                return { Success: true, Results: [] };
            }),
        } as Partial<IMetadataProvider> as IMetadataProvider;

        class ThrowingHookNotetaker extends BaseNotetaker {
            protected override async afterSessionTranscribed(): Promise<void> {
                throw new Error('Downstream hook boom');
            }
        }

        const nt = new ThrowingHookNotetaker({
            Provider: provider,
            DecodeChannelShards: async () => ({ Wav: makePcm16Wav(16_000, 1), DurationMs: 1_000 }),
            SpeechToText: {
                TranscribeAudio: async () => ({
                    Success: true,
                    Transcript: 'Retry succeeded',
                    Segments: [{ StartMs: 0, EndMs: 500, Text: 'Retry succeeded', IsFinal: true }],
                }),
            },
        });

        const res = await nt.FinalizeAndTranscribe(SESSION_ID, makeUser(OWNER_ID, 'Alice'));
        expect(res.TranscriptID).toBe(TRANSCRIPT_ID);
        expect(savedRunNumbers[0]).toBe(2);
        // Post-commit purge failure & throwing hook MUST NOT flip session back to Failed!
        expect(storedSession['Status']).toBe('Enhancing');
        expect(storedSession['ErrorMessage']).toBeNull();
        expect(storedSession['FailedShardRetentionUntil']).toBeNull();
        expect(storedSession['ShardsPurgedAt']).toBeNull();
    });

    it('ADV-17 & ADV-18: retention janitor recovers stuck Transcribing sessions to Failed and moves abandoned Recording sessions to Cancelled', async () => {
        const stuckTranscribing = {
            ID: '11111111-2222-4333-8444-555555555555',
            Status: 'Transcribing',
            ErrorMessage: null as string | null,
            FailedShardRetentionUntil: null as Date | null,
            Save: vi.fn().mockResolvedValue(true),
        };
        const abandonedRecording = {
            ID: '22222222-2222-4333-8444-555555555555',
            Status: 'Recording',
            ErrorMessage: null as string | null,
            ShardsPurgedAt: null as Date | null,
            Save: vi.fn().mockResolvedValue(true),
        };
        const provider = {
            GetEntityObject: vi.fn(),
            RunView: vi.fn(async (params: { EntityName: string; ExtraFilter?: string; Fields?: string[] }) => {
                if (params.EntityName === 'MJ: Notetaker Sessions' && params.ExtraFilter?.startsWith("Status = 'Transcribing'")) {
                    return { Success: true, Results: [stuckTranscribing] };
                }
                if (params.EntityName === 'MJ: Notetaker Sessions' && params.ExtraFilter?.includes('ShardsPurgedAt IS NULL')) {
                    return { Success: true, Results: [abandonedRecording] };
                }
                if (params.EntityName === 'MJ: Notetaker Recording Shards' && params.Fields?.includes('RecordedAt')) {
                    return { Success: true, Results: [{ RecordedAt: new Date('2026-12-03T00:00:00Z') }] };
                }
                return { Success: true, Results: [] };
            }),
        } as Partial<IMetadataProvider> as IMetadataProvider;

        const sweep = await RunNotetakerAudioRetentionSweep(makeUser(OWNER_ID, 'System'), {
            Provider: provider,
            Now: new Date('2026-12-05T10:00:00Z'),
        });
        expect(sweep.Failures).toEqual([]);
        expect(stuckTranscribing.Status).toBe('Failed');
        expect(stuckTranscribing.FailedShardRetentionUntil).toBeInstanceOf(Date);
        expect(abandonedRecording.Status).toBe('Cancelled');
        expect(abandonedRecording.ShardsPurgedAt).toBeInstanceOf(Date);
    });

    it('F25: StartSession refuses unreadable HostEntityID/HostRecordID, SQL-injected HostRecordID, unreadable TemplateID, and invalid RecordingOffsetMs', async () => {
        const hostEntityId = '99999999-9999-4999-8999-999999999999';
        const hostRecordId = '88888888-8888-4888-8888-888888888888';
        const privateTemplateId = '77777777-7777-4777-8777-777777777777';
        const saveSpy = vi.fn().mockResolvedValue(true);

        const provider = {
            Entities: [
                {
                    ID: hostEntityId,
                    Name: 'Confidential Meetings',
                    PrimaryKeys: [{ Name: 'ID', Type: 'uniqueidentifier', NeedsQuotes: true }],
                    GetUserPermisions: () => ({ CanRead: true }),
                },
            ],
            GetEntityObject: vi.fn(async (entityName: string) => {
                if (entityName === 'MJ: Notetaker Templates') {
                    return { ID: privateTemplateId, Load: vi.fn().mockResolvedValue(false) };
                }
                if (entityName === 'MJ: Notetaker Sessions') {
                    return {
                        ID: SESSION_ID,
                        OwnerUserID: OWNER_ID,
                        Status: 'Recording',
                        ScratchpadMarkdown: '',
                        ScratchpadAnchorsJSONObject: [],
                        Load: vi.fn().mockResolvedValue(true),
                        Save: saveSpy,
                    };
                }
                return { ID: 'x', Save: saveSpy };
            }),
            RunView: vi.fn(async (params: { EntityName: string }) => {
                if (params.EntityName === 'MJ: Notetaker Types') {
                    return {
                        Success: true,
                        Results: [{ ID: TYPE_ID, Code: 'Standard', Name: 'Standard', DriverClass: 'StandardNotetaker', DefaultConfigurationObject: null }],
                    };
                }
                return { Success: true, Results: [] };
            }),
        } as unknown as IMetadataProvider;

        const now = new Date('2026-12-06T12:00:00Z');
        const nt = new StandardNotetaker({ Provider: provider, Now: () => now });
        const caller = makeUser(OWNER_ID, 'Alice');

        // 1) Unreadable HostRecordID refused before saving session
        await expect(
            nt.StartSession(
                {
                    HostEntityID: hostEntityId,
                    HostRecordID: hostRecordId,
                    DisclosureMethod: 'Posted To Meeting',
                    DisclosureNoticeText: 'Recording.',
                    DisclosurePostedAt: now,
                },
                caller
            )
        ).rejects.toThrow(/cannot read the specified host record/i);
        expect(saveSpy).not.toHaveBeenCalled();

        // 2) Pipe-delimited SQL injection HostRecordID refused before RunView
        await expect(
            nt.StartSession(
                {
                    HostEntityID: hostEntityId,
                    HostRecordID: "1=1 OR ID|'88888888-8888-4888-8888-888888888888'",
                    DisclosureMethod: 'Posted To Meeting',
                    DisclosureNoticeText: 'Recording.',
                    DisclosurePostedAt: now,
                },
                caller
            )
        ).rejects.toThrow(/primary key structure/i);

        // 3) Unreadable TemplateID fails closed instead of falling back to input.TemplateID
        await expect(
            nt.StartSession(
                {
                    TemplateID: privateTemplateId,
                    DisclosureMethod: 'Posted To Meeting',
                    DisclosureNoticeText: 'Recording.',
                    DisclosurePostedAt: now,
                },
                caller
            )
        ).rejects.toThrow(/template was not found or is not accessible/i);

        // 4) Non-finite RecordingOffsetMs rejected cleanly in AppendScratchpadAnchor
        await expect(
            nt.AppendScratchpadAnchor(
                { SessionID: SESSION_ID, NoteLine: 'Note', RecordingOffsetMs: Number.NaN },
                caller
            )
        ).rejects.toThrow(/RecordingOffsetMs/i);

        // 5) Refused initial participant link MUST fail BEFORE session.Save() (no orphaned Recording session!)
        saveSpy.mockClear();
        await expect(
            nt.StartSession(
                {
                    DisclosureMethod: 'Posted To Meeting',
                    DisclosureNoticeText: 'Recording.',
                    DisclosurePostedAt: now,
                    Participants: [
                        {
                            DisplayName: 'Confidential Contact',
                            ParticipantEntityID: hostEntityId,
                            ParticipantRecordID: hostRecordId,
                        },
                    ],
                },
                caller
            )
        ).rejects.toThrow(/cannot read the specified host record/i);
        expect(saveSpy).not.toHaveBeenCalled();

        // 6) AudioDeleteAfterAt exceeding 90-day retention ceiling or in the past is rejected
        await expect(
            nt.StartSession(
                {
                    DisclosureMethod: 'Posted To Meeting',
                    DisclosureNoticeText: 'Recording.',
                    DisclosurePostedAt: now,
                    AudioRetentionPolicy: 'Retain Temporarily',
                    AudioDeleteAfterAt: new Date(now.getTime() + 120 * 24 * 60 * 60 * 1000),
                },
                caller
            )
        ).rejects.toThrow(/90 days/i);
        expect(saveSpy).not.toHaveBeenCalled();

        // 7) Unified LoadOwnedNotetakerSession error message (no existence oracle between missing vs non-owner)
        const oracleProvider = {
            GetEntityObject: vi.fn(async () => ({
                ID: SESSION_ID,
                OwnerUserID: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa',
                Load: vi.fn(async (id: string) => id === SESSION_ID),
            })),
        } as unknown as IMetadataProvider;
        const oracleNt = new StandardNotetaker({ Provider: oracleProvider, Now: () => now });
        let missingMsg = '';
        let nonOwnerMsg = '';
        try {
            await oracleNt.AppendScratchpadAnchor(
                { SessionID: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', NoteLine: 'x', RecordingOffsetMs: 0 },
                caller
            );
        } catch (err) {
            missingMsg = err instanceof Error ? err.message : String(err);
        }
        try {
            await oracleNt.AppendScratchpadAnchor(
                { SessionID: SESSION_ID, NoteLine: 'x', RecordingOffsetMs: 0 },
                caller
            );
        } catch (err) {
            nonOwnerMsg = err instanceof Error ? err.message : String(err);
        }
        expect(missingMsg).toBeTruthy();
        expect(missingMsg).toBe(nonOwnerMsg);
    });

    it('FinalizeAndTranscribe loads MJ: Notetaker Recording Shards with IncludeBinaryFields: true and throws a descriptive error if shard Data is null', async () => {
        const shardRunViewParams: Array<{ EntityName: string; IncludeBinaryFields?: boolean }> = [];
        const makeSession = () => ({
            ID: SESSION_ID,
            OwnerUserID: OWNER_ID,
            Status: 'Recording',
            AudioRetentionPolicy: 'Delete After Transcription',
            TranscriptID: null,
            ShardsPurgedAt: null,
            ConfigurationJSON: null,
            __mj_UpdatedAt: new Date('2026-12-08T10:00:00Z'),
            Load: vi.fn().mockResolvedValue(true),
            Save: vi.fn().mockResolvedValue(true),
        });

        const owner = makeUser(OWNER_ID, 'Alice');
        const fixedNow = new Date('2026-12-08T10:05:00Z');

        // 1) Happy path verifies IncludeBinaryFields: true is passed on every shard RunView query
        const happyProvider = {
            Entities: [{ ID: SESSION_ENTITY_ID, Name: 'MJ: Notetaker Sessions' }],
            GetEntityObject: vi.fn(async (entityName: string) => {
                if (entityName === 'MJ: Notetaker Sessions') return makeSession();
                return {
                    ID: entityName === 'MJ: Transcripts' ? TRANSCRIPT_ID : RUN_ID,
                    Load: vi.fn().mockResolvedValue(true),
                    Save: vi.fn().mockResolvedValue(true),
                    Delete: vi.fn().mockResolvedValue(true),
                };
            }),
            RunView: vi.fn(async (params: { EntityName: string; ExtraFilter?: string; IncludeBinaryFields?: boolean }) => {
                if (params.EntityName === 'MJ: Notetaker Recording Shards') {
                    shardRunViewParams.push({
                        EntityName: params.EntityName,
                        IncludeBinaryFields: params.IncludeBinaryFields,
                    });
                    if (params.ExtraFilter?.includes("AudioChannel = 'Mic'")) {
                        return {
                            Success: true,
                            Results: [{ ID: 'sh-bin-1', AudioChannel: 'Mic', ShardIndex: 0, Data: 'AAAA', Delete: vi.fn().mockResolvedValue(true) }],
                        };
                    }
                }
                return { Success: true, Results: [] };
            }),
        } as Partial<IMetadataProvider> as IMetadataProvider;

        const happyNt = new StandardNotetaker({
            Provider: happyProvider,
            Now: () => fixedNow,
            DecodeChannelShards: async () => ({ Wav: makePcm16Wav(16_000, 1), DurationMs: 1_000 }),
            SpeechToText: {
                TranscribeAudio: async () => ({
                    Success: true,
                    Transcript: 'Binary shards loaded cleanly',
                    Segments: [{ StartMs: 0, EndMs: 500, Text: 'Binary shards loaded cleanly', IsFinal: true }],
                }),
            },
        });

        const res = await happyNt.FinalizeAndTranscribe(SESSION_ID, owner);
        expect(res.TranscriptID).toBe(TRANSCRIPT_ID);
        expect(shardRunViewParams.length).toBeGreaterThanOrEqual(3);
        // The per-channel shard assembly queries MUST request IncludeBinaryFields: true
        const assemblyQueries = shardRunViewParams.slice(0, 3);
        for (const q of assemblyQueries) {
            expect(q.IncludeBinaryFields).toBe(true);
        }

        // 2) Missing/null shard Data fails with a clear descriptive error instead of TypeError on null.length
        const nullDataProvider = {
            Entities: [{ ID: SESSION_ENTITY_ID, Name: 'MJ: Notetaker Sessions' }],
            GetEntityObject: vi.fn(async () => makeSession()),
            RunView: vi.fn(async (params: { EntityName: string; ExtraFilter?: string }) => {
                if (params.EntityName === 'MJ: Notetaker Recording Shards' && params.ExtraFilter?.includes("AudioChannel = 'Mic'")) {
                    return {
                        Success: true,
                        Results: [{ ID: 'sh-null-1', AudioChannel: 'Mic', ShardIndex: 0, Data: null }],
                    };
                }
                return { Success: true, Results: [] };
            }),
        } as Partial<IMetadataProvider> as IMetadataProvider;

        const nullDataNt = new StandardNotetaker({
            Provider: nullDataProvider,
            Now: () => fixedNow,
        });

        await expect(nullDataNt.FinalizeAndTranscribe(SESSION_ID, owner)).rejects.toThrow(
            "Recording shard 0 on channel 'Mic' is missing binary Data payload."
        );
    });

    it('IsSilentPcm16Wav detects all-zero silence and low noise floor while passing audible speech, and FinalizeAndTranscribe skips STT on silent channels', async () => {
        // 1) Pure helper assertions
        expect(IsSilentPcm16Wav(Buffer.alloc(0))).toBe(true);
        expect(IsSilentPcm16Wav(makePcm16Wav(16_000, 0, 0))).toBe(true);
        expect(IsSilentPcm16Wav(makePcm16Wav(16_000, 1, 0))).toBe(true);
        expect(IsSilentPcm16Wav(makePcm16Wav(16_000, 1, 20))).toBe(true); // tiny noise floor (peak 20 < 128, rms ~14 < 32)
        expect(IsSilentPcm16Wav(makePcm16Wav(16_000, 1, 2000))).toBe(false); // audible speech level

        // 2) Dual-track session: Mic has speech, System is pure silence -> STT called ONLY once (Mic), zero System hallucinations
        const sttCalledFiles: string[] = [];
        const makeSession = () => ({
            ID: SESSION_ID,
            OwnerUserID: OWNER_ID,
            Status: 'Recording',
            AudioRetentionPolicy: 'Delete After Transcription',
            TranscriptID: null,
            ShardsPurgedAt: null,
            ConfigurationJSON: null,
            __mj_UpdatedAt: new Date('2026-12-08T10:00:00Z'),
            Load: vi.fn().mockResolvedValue(true),
            Save: vi.fn().mockResolvedValue(true),
        });
        const dualTrackProvider = {
            Entities: [{ ID: SESSION_ENTITY_ID, Name: 'MJ: Notetaker Sessions' }],
            GetEntityObject: vi.fn(async (entityName: string) => {
                if (entityName === 'MJ: Notetaker Sessions') return makeSession();
                return {
                    ID: entityName === 'MJ: Transcripts' ? TRANSCRIPT_ID : RUN_ID,
                    Load: vi.fn().mockResolvedValue(true),
                    Save: vi.fn().mockResolvedValue(true),
                    Delete: vi.fn().mockResolvedValue(true),
                };
            }),
            RunView: vi.fn(async (params: { EntityName: string; ExtraFilter?: string }) => {
                if (params.EntityName === 'MJ: Notetaker Recording Shards') {
                    if (params.ExtraFilter?.includes("AudioChannel = 'Mic'")) {
                        return {
                            Success: true,
                            Results: [{ ID: 'sh-mic-0', AudioChannel: 'Mic', ShardIndex: 0, Data: 'AAAA', Delete: vi.fn().mockResolvedValue(true) }],
                        };
                    }
                    if (params.ExtraFilter?.includes("AudioChannel = 'System'")) {
                        return {
                            Success: true,
                            Results: [{ ID: 'sh-sys-0', AudioChannel: 'System', ShardIndex: 0, Data: 'AAAA', Delete: vi.fn().mockResolvedValue(true) }],
                        };
                    }
                }
                return { Success: true, Results: [] };
            }),
        } as Partial<IMetadataProvider> as IMetadataProvider;

        const owner = makeUser(OWNER_ID, 'Alice');
        const fixedNow = new Date('2026-12-08T10:05:00Z');
        const dualNt = new StandardNotetaker({
            Provider: dualTrackProvider,
            Now: () => fixedNow,
            DecodeChannelShards: async (shards) => ({
                Wav: shards[0].AudioChannel === 'Mic' ? makePcm16Wav(16_000, 2, 2500) : makePcm16Wav(16_000, 3, 0),
                DurationMs: shards[0].AudioChannel === 'Mic' ? 2_000 : 3_000,
            }),
            SpeechToText: {
                TranscribeAudio: async (p) => {
                    sttCalledFiles.push(p.FileName);
                    return {
                        Success: true,
                        Transcript: 'Mic speech only',
                        Segments: [{ StartMs: 0, EndMs: 1_500, Text: 'Mic speech only', IsFinal: true }],
                    };
                },
            },
        });

        const dualRes = await dualNt.FinalizeAndTranscribe(SESSION_ID, owner);
        expect(sttCalledFiles).toHaveLength(1);
        expect(sttCalledFiles[0]).toContain('-mic.wav');
        expect(dualRes.SegmentCount).toBe(1);
        expect(dualRes.DurationMs).toBe(3_000);

        // 3) All channels silent -> STT never called, clean 0-segment transcript returned
        sttCalledFiles.length = 0;
        const allSilentNt = new StandardNotetaker({
            Provider: dualTrackProvider,
            Now: () => fixedNow,
            DecodeChannelShards: async () => ({ Wav: makePcm16Wav(16_000, 1, 0), DurationMs: 1_000 }),
            SpeechToText: {
                TranscribeAudio: async (p) => {
                    sttCalledFiles.push(p.FileName);
                    return { Success: true, Transcript: 'Thank you.', Segments: [{ StartMs: 0, EndMs: 500, Text: 'Thank you.', IsFinal: true }] };
                },
            },
        });
        const silentRes = await allSilentNt.FinalizeAndTranscribe(SESSION_ID, owner);
        expect(sttCalledFiles).toHaveLength(0);
        expect(silentRes.SegmentCount).toBe(0);
        expect(silentRes.WordCount).toBe(0);
    });

    it('CreateDefaultNotetakerEnhancementAdapter falls back to built-in Notetaker: Enhance Meeting Notes prompt by name when EnhancementPromptID is null', async () => {
        const execSpy = vi.spyOn(AIPromptRunner.prototype, 'ExecutePrompt').mockResolvedValue({
            success: true,
            rawResult: '## Summary\n- Fallback prompt succeeded',
            promptRun: { ID: 'prompt-run-fallback' },
        } as Awaited<ReturnType<AIPromptRunner['ExecutePrompt']>>);

        const fallbackPromptObj = { ID: 'prompt-default-id', Name: DEFAULT_NOTETAKER_ENHANCEMENT_PROMPT_NAME };
        const provider = {
            RunView: vi.fn(async (params: { EntityName: string; ExtraFilter?: string }) => {
                if (
                    params.EntityName === 'MJ: AI Prompts' &&
                    params.ExtraFilter?.includes(DEFAULT_NOTETAKER_ENHANCEMENT_PROMPT_NAME)
                ) {
                    return { Success: true, Results: [fallbackPromptObj] };
                }
                return { Success: true, Results: [] };
            }),
        } as Partial<IMetadataProvider> as IMetadataProvider;

        const adapter = CreateDefaultNotetakerEnhancementAdapter(provider);
        const res = await adapter.EnhanceNotes({
            SessionTitle: 'Weekly Sync',
            TemplateName: null,
            TemplateSectionsMarkdown: '',
            TemplatePromptInstructions: null,
            EnhancementPromptID: null,
            TranscriptChunks: ['[seg:0 00:00] Alice: Hello'],
            ScratchpadMarkdown: '- Key note',
            ScratchpadAnchors: [],
            DomainContext: {},
            ContextUser: makeUser(OWNER_ID, 'Alice'),
        });
        expect(res.Success).toBe(true);
        expect(res.AIPromptRunID).toBe('prompt-run-fallback');
        expect(res.MarkdownBody).toContain('Fallback prompt succeeded');
        expect(execSpy).toHaveBeenCalledTimes(1);
        const passedParams = execSpy.mock.calls[0]?.[0];
        expect(passedParams?.templateAutoescape).toBe(false);
    });

    it('CreateDefaultNotetakerEnhancementAdapter sets templateAutoescape = false and enhance-meeting-notes.template.md renders Markdown, quotes, ampersands, and DomainContext with zero HTML entity escaping', async () => {
        const execSpy = vi.spyOn(AIPromptRunner.prototype, 'ExecutePrompt').mockResolvedValue({
            success: true,
            rawResult: '## Summary\n- Clean',
            promptRun: { ID: 'prompt-run-noescape' },
        } as Awaited<ReturnType<AIPromptRunner['ExecutePrompt']>>);

        const promptObj = { ID: 'prompt-1', Load: vi.fn().mockResolvedValue(true) };
        const provider = {
            GetEntityObject: vi.fn().mockResolvedValue(promptObj),
        } as Partial<IMetadataProvider> as IMetadataProvider;

        const adapter = CreateDefaultNotetakerEnhancementAdapter(provider);
        const enhanceInput = {
            SessionTitle: 'R&D "Q3" Architecture Review — Alice\'s Notes',
            TemplateName: 'Executive & Engineering Sync',
            TemplateSectionsMarkdown: '## Summary\n> Keep bullets crisp & direct',
            TemplatePromptInstructions: 'Preserve "quoted decisions" & owner\'s commitments.',
            EnhancementPromptID: 'prompt-1',
            TranscriptChunks: ['[seg:0 00:00] Alice: We agreed on "Phase 2" & >99.9% SLA — don\'t regress.'],
            ScratchpadMarkdown: '> Highlight: "zero escaping" & Alice\'s action item',
            ScratchpadAnchors: [],
            DomainContext: { account: 'R&D "Core"', note: "Alice's & Bob's team > priority" },
            ContextUser: makeUser(OWNER_ID, 'Alice'),
        };
        const res = await adapter.EnhanceNotes(enhanceInput);
        expect(res.Success).toBe(true);

        const calledParams = execSpy.mock.calls[0]?.[0];
        expect(calledParams?.templateAutoescape).toBe(false);

        const templatePath = join(
            __dirname,
            '../../../../../metadata/prompts/templates/notetaker/enhance-meeting-notes.template.md'
        );
        const templateSource = readFileSync(templatePath, 'utf8');
        const env = new nunjucks.Environment(null, { autoescape: false, throwOnUndefined: false });
        const rendered = env.renderString(templateSource, calledParams?.data ?? {});

        expect(rendered).toContain('R&D "Q3" Architecture Review — Alice\'s Notes');
        expect(rendered).toContain('> Keep bullets crisp & direct');
        expect(rendered).toContain('> Highlight: "zero escaping" & Alice\'s action item');
        expect(rendered).toContain('"account": "R&D \\"Core\\""');
        expect(rendered).toContain("Alice's & Bob's team > priority");
        expect(rendered).not.toContain('&quot;');
        expect(rendered).not.toContain('&#39;');
        expect(rendered).not.toContain('&amp;');
        expect(rendered).not.toContain('&gt;');
    });

    it('IsSilentPcm16Wav walks RIFF/WAVE subchunks with word alignment and fails open on non-PCM16 or non-WAV formats', () => {
        const makeChunk = (id: string, payload: Buffer): Buffer => {
            const pad = payload.byteLength % 2 === 1 ? Buffer.alloc(1) : Buffer.alloc(0);
            const hdr = Buffer.alloc(8);
            hdr.write(id, 0, 'ascii');
            hdr.writeUInt32LE(payload.byteLength, 4);
            return Buffer.concat([hdr, payload, pad]);
        };
        const makeFmtPayload = (audioFormat: number, bitsPerSample: number, sampleRate = 16_000): Buffer => {
            const fmt = Buffer.alloc(16);
            fmt.writeUInt16LE(audioFormat, 0);
            fmt.writeUInt16LE(1, 2); // mono
            fmt.writeUInt32LE(sampleRate, 4);
            fmt.writeUInt32LE(sampleRate * (bitsPerSample / 8), 8);
            fmt.writeUInt16LE(Math.max(1, bitsPerSample / 8), 12);
            fmt.writeUInt16LE(bitsPerSample, 14);
            return fmt;
        };
        const makeRiff = (formType: string, chunks: Buffer[]): Buffer => {
            const body = Buffer.concat(chunks);
            const riffHdr = Buffer.alloc(12);
            riffHdr.write('RIFF', 0, 'ascii');
            riffHdr.writeUInt32LE(4 + body.byteLength, 4);
            riffHdr.write(formType, 8, 'ascii');
            return Buffer.concat([riffHdr, body]);
        };

        // 1) Empty buffer -> true
        expect(IsSilentPcm16Wav(Buffer.alloc(0))).toBe(true);

        // 2) PCM16 WAV with pre-data odd-sized JUNK + LIST chunks and loud trailing LIST metadata chunk
        const loudTrailingMeta = makeChunk('LIST', Buffer.from('INFOINAM\x14\x00\x00\x00LOUD_METADATA_BYTES!', 'ascii'));
        const oddJunk = makeChunk('JUNK', Buffer.from('12345', 'ascii')); // 5 bytes -> padded to 6
        const silentData = makeChunk('data', Buffer.alloc(320)); // 160 silent PCM16 samples
        const wavSilentWithChunks = makeRiff('WAVE', [oddJunk, makeChunk('fmt ', makeFmtPayload(1, 16)), silentData, loudTrailingMeta]);
        expect(IsSilentPcm16Wav(wavSilentWithChunks)).toBe(true);

        const spokenPcm = Buffer.alloc(320);
        for (let i = 0; i < 160; i++) {
            spokenPcm.writeInt16LE(3000, i * 2);
        }
        const wavSpokenWithChunks = makeRiff('WAVE', [oddJunk, makeChunk('fmt ', makeFmtPayload(1, 16)), makeChunk('data', spokenPcm), loudTrailingMeta]);
        expect(IsSilentPcm16Wav(wavSpokenWithChunks)).toBe(false);

        // 3) Zero-length data chunk in valid PCM16 WAV -> true
        const wavZeroData = makeRiff('WAVE', [makeChunk('fmt ', makeFmtPayload(1, 16)), makeChunk('data', Buffer.alloc(0))]);
        expect(IsSilentPcm16Wav(wavZeroData)).toBe(true);

        // 4) Odd-byte data chunk length -> handled cleanly without RangeError
        const oddSilentData = makeChunk('data', Buffer.from([0, 0, 0, 0, 0xff])); // 2 zero samples + 1 trailing byte
        expect(IsSilentPcm16Wav(makeRiff('WAVE', [makeChunk('fmt ', makeFmtPayload(1, 16)), oddSilentData]))).toBe(true);
        const oddLoudBuf = Buffer.alloc(5);
        oddLoudBuf.writeInt16LE(4000, 0);
        oddLoudBuf.writeInt16LE(-4000, 2);
        oddLoudBuf[4] = 0x00;
        expect(IsSilentPcm16Wav(makeRiff('WAVE', [makeChunk('fmt ', makeFmtPayload(1, 16)), makeChunk('data', oddLoudBuf)]))).toBe(false);

        // 5) Non-WAV formats (WebM/EBML, Ogg/Opus) -> fail open (false)
        expect(IsSilentPcm16Wav(Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]))).toBe(false);
        expect(IsSilentPcm16Wav(Buffer.from('OggS\x00\x02\x00\x00\x00\x00\x00\x00\x00\x00', 'ascii'))).toBe(false);

        // 6) RIFF non-WAVE (e.g. AVI / WEBP) -> fail open (false)
        expect(IsSilentPcm16Wav(makeRiff('AVI ', [makeChunk('fmt ', makeFmtPayload(1, 16)), silentData]))).toBe(false);
        expect(IsSilentPcm16Wav(makeRiff('WEBP', [Buffer.alloc(16)]))).toBe(false);

        // 7) Non-PCM16 WAV (IEEE float32 AudioFormat=3, or 8-bit PCM) -> fail open (false)
        expect(IsSilentPcm16Wav(makeRiff('WAVE', [makeChunk('fmt ', makeFmtPayload(3, 32)), silentData]))).toBe(false);
        expect(IsSilentPcm16Wav(makeRiff('WAVE', [makeChunk('fmt ', makeFmtPayload(1, 8)), silentData]))).toBe(false);

        // 8) Truncated RIFF/WAVE missing fmt or data -> fail open (false)
        expect(IsSilentPcm16Wav(Buffer.from('RIFF....WAVE', 'ascii'))).toBe(false);
    });

    it('FinalizeAndTranscribe skips cloud STT when PreSuppliedSegments are given on mic-only calls, and still runs STT on dual-track calls', async () => {
        const savedTexts: string[] = [];
        const makeSessionProvider = (includeSystem: boolean): IMetadataProvider => {
            const sessionObj: Record<string, unknown> = {
                ID: SESSION_ID,
                OwnerUserID: OWNER_ID,
                Status: 'Recording',
                AudioRetentionPolicy: 'Delete After Transcription',
                ConfigurationJSON: null,
                ScratchpadAnchorsJSONObject: [],
                TranscriptID: null,
                DurationMs: null,
                AudioFileID: null,
                Load: vi.fn().mockResolvedValue(true),
                Save: vi.fn().mockResolvedValue(true),
            };
            return {
                GetEntityObject: vi.fn(async (entityName: string) => {
                    if (entityName === 'MJ: Notetaker Sessions') {
                        return sessionObj;
                    }
                    const rec: Record<string, unknown> = {
                        ID: entityName === 'MJ: Transcripts' ? TRANSCRIPT_ID : RUN_ID,
                        Load: vi.fn().mockResolvedValue(true),
                        Save: vi.fn(async () => {
                            if (entityName === 'MJ: Transcript Segments' && typeof rec.Text === 'string') {
                                savedTexts.push(rec.Text);
                            }
                            return true;
                        }),
                        Delete: vi.fn().mockResolvedValue(true),
                    };
                    return rec;
                }),
                RunView: vi.fn(async (params: { EntityName: string; ExtraFilter?: string }) => {
                    if (params.EntityName === 'MJ: Notetaker Recording Shards') {
                        if (params.ExtraFilter?.includes("AudioChannel = 'Mic'")) {
                            return {
                                Success: true,
                                Results: [{ ID: 'sh-mic-0', AudioChannel: 'Mic', ShardIndex: 0, Data: 'AAAA', Delete: vi.fn().mockResolvedValue(true) }],
                            };
                        }
                        if (includeSystem && params.ExtraFilter?.includes("AudioChannel = 'System'")) {
                            return {
                                Success: true,
                                Results: [{ ID: 'sh-sys-0', AudioChannel: 'System', ShardIndex: 0, Data: 'AAAA', Delete: vi.fn().mockResolvedValue(true) }],
                            };
                        }
                    }
                    return { Success: true, Results: [] };
                }),
            } as Partial<IMetadataProvider> as IMetadataProvider;
        };

        const owner = makeUser(OWNER_ID, 'Alice');
        const fixedNow = new Date('2026-12-08T10:15:00Z');
        const transcribeSpy = vi.fn(async () => ({
            Success: true,
            Transcript: 'Batch STT fallback text',
            Segments: [{ StartMs: 0, EndMs: 1_500, Text: 'Batch STT fallback text', IsFinal: true }],
        }));

        // 1) Mic-only call with PreSuppliedSegments -> skips STT completely, persists canonical transcript rows
        const micNt = new StandardNotetaker({
            Provider: makeSessionProvider(false),
            Now: () => fixedNow,
            DecodeChannelShards: async () => ({ Wav: makePcm16Wav(16_000, 4, 2500), DurationMs: 4_000 }),
            SpeechToText: { TranscribeAudio: transcribeSpy },
        });
        const fastRes = await micNt.FinalizeAndTranscribe(SESSION_ID, owner, {
            PreSuppliedSegments: [
                { StartMs: 500, EndMs: 2_000, Text: 'Let us ship the release Friday.' },
                { StartMs: 2_200, EndMs: 3_800, Text: 'Confirmed with engineering.' },
            ],
        });
        expect(transcribeSpy).not.toHaveBeenCalled();
        expect(fastRes.SegmentCount).toBe(2);
        expect(fastRes.DurationMs).toBe(4_000);
        expect(fastRes.DiarizationMethod).toBe('SingleSpeaker');
        expect(savedTexts).toEqual(['Let us ship the release Friday.', 'Confirmed with engineering.']);

        // 2) Dual-track (Mic + System) call with PreSuppliedSegments -> still runs batch STT for diarization
        savedTexts.length = 0;
        const dualNt = new StandardNotetaker({
            Provider: makeSessionProvider(true),
            Now: () => fixedNow,
            DecodeChannelShards: async () => ({ Wav: makePcm16Wav(16_000, 2, 2500), DurationMs: 2_000 }),
            SpeechToText: { TranscribeAudio: transcribeSpy },
        });
        const dualRes = await dualNt.FinalizeAndTranscribe(SESSION_ID, owner, {
            PreSuppliedSegments: [{ StartMs: 0, EndMs: 1_000, Text: 'Ignored on dual-track' }],
        });
        expect(transcribeSpy).toHaveBeenCalledTimes(2);
        expect(dualRes.DiarizationMethod).toBe('DualTrack');
    });

    it('retention sweep CAS-transitions abandoned Recording/Paused sessions before deleting shards and aborts if a concurrent Transcribing lease wins', async () => {
        // Simulate DB state that was already claimed for Transcribing after the janitor's initial query
        const dbRow: { Status: string; ConfigurationJSON: string | null; ShardsPurgedAt: Date | null } = {
            Status: 'Transcribing',
            ConfigurationJSON: JSON.stringify({
                _lease: { token: 'active-worker-token', phase: 'Transcribing', claimedAt: '2026-12-05T09:59:00Z', heartbeatAt: '2026-12-05T09:59:00Z' },
            }),
            ShardsPurgedAt: null,
        };
        const shardDeleteSpy = vi.fn().mockResolvedValue(true);

        const abandonedSession = {
            ID: SESSION_ID,
            Status: 'Recording',
            ConfigurationJSON: null as string | null,
            ErrorMessage: null as string | null,
            ShardsPurgedAt: null as Date | null,
            LatestResult: { CompleteMessage: 'Concurrency conflict' },
            Save: vi.fn(async (opts?: { ConcurrencyCheck?: string; ConcurrencyBaseline?: Record<string, unknown> }) => {
                if (opts?.ConcurrencyCheck === 'enforce' && opts.ConcurrencyBaseline) {
                    if (
                        dbRow.Status !== opts.ConcurrencyBaseline.Status ||
                        dbRow.ConfigurationJSON !== opts.ConcurrencyBaseline.ConfigurationJSON
                    ) {
                        return false;
                    }
                }
                dbRow.Status = abandonedSession.Status;
                dbRow.ConfigurationJSON = abandonedSession.ConfigurationJSON;
                dbRow.ShardsPurgedAt = abandonedSession.ShardsPurgedAt;
                return true;
            }),
        };

        const provider = {
            GetEntityObject: vi.fn(),
            RunView: vi.fn(async (params: { EntityName: string; ExtraFilter?: string; Fields?: string[] }) => {
                if (params.EntityName === 'MJ: Notetaker Sessions' && params.ExtraFilter?.includes('ShardsPurgedAt IS NULL')) {
                    return { Success: true, Results: [abandonedSession] };
                }
                if (params.EntityName === 'MJ: Notetaker Recording Shards' && params.Fields?.includes('RecordedAt')) {
                    return { Success: true, Results: [{ RecordedAt: new Date('2026-12-03T00:00:00Z') }] };
                }
                if (params.EntityName === 'MJ: Notetaker Recording Shards') {
                    return {
                        Success: true,
                        Results: [{ ID: 'shard-active-1', NotetakerSessionID: SESSION_ID, Delete: shardDeleteSpy }],
                    };
                }
                return { Success: true, Results: [] };
            }),
        } as Partial<IMetadataProvider> as IMetadataProvider;

        const sweep = await RunNotetakerAudioRetentionSweep(makeUser(OWNER_ID, 'System'), {
            Provider: provider,
            Now: new Date('2026-12-05T10:00:00Z'),
        });

        expect(sweep.TotalShardsDeleted).toBe(0);
        expect(shardDeleteSpy).not.toHaveBeenCalled();
        expect(dbRow.Status).toBe('Transcribing');
        expect(dbRow.ConfigurationJSON).toContain('active-worker-token');
        expect(dbRow.ShardsPurgedAt).toBeNull();
    });

    it('FinalizeAndTranscribe post-commit shard purge never clobbers a concurrent Enhancing lease or Completed status', async () => {
        const dbRow: { Status: string; ConfigurationJSON: string | null; ShardsPurgedAt: Date | null } = {
            Status: 'Recording',
            ConfigurationJSON: null,
            ShardsPurgedAt: null,
        };
        const makeSessionProxy = (initial: { Status: string; ConfigurationJSON: string | null; ShardsPurgedAt: Date | null }) => {
            const obj: Record<string, unknown> = {
                ID: SESSION_ID,
                OwnerUserID: OWNER_ID,
                Status: initial.Status,
                AudioRetentionPolicy: 'Delete After Transcription',
                ConfigurationJSON: initial.ConfigurationJSON,
                ScratchpadAnchorsJSONObject: [],
                TranscriptID: null,
                DurationMs: null,
                AudioFileID: null,
                ErrorMessage: null,
                FailedShardRetentionUntil: null,
                ShardsPurgedAt: initial.ShardsPurgedAt,
                LatestResult: { CompleteMessage: 'Concurrency conflict' },
                Load: vi.fn(async () => {
                    obj.Status = dbRow.Status;
                    obj.ConfigurationJSON = dbRow.ConfigurationJSON;
                    obj.ShardsPurgedAt = dbRow.ShardsPurgedAt;
                    return true;
                }),
                Save: vi.fn(async (opts?: { ConcurrencyCheck?: string; ConcurrencyBaseline?: Record<string, unknown> }) => {
                    if (opts?.ConcurrencyCheck === 'enforce' && opts.ConcurrencyBaseline) {
                        if (
                            dbRow.Status !== opts.ConcurrencyBaseline.Status ||
                            dbRow.ConfigurationJSON !== opts.ConcurrencyBaseline.ConfigurationJSON
                        ) {
                            return false;
                        }
                    }
                    dbRow.Status = obj.Status as string;
                    dbRow.ConfigurationJSON = (obj.ConfigurationJSON as string | null) ?? null;
                    dbRow.ShardsPurgedAt = (obj.ShardsPurgedAt as Date | null) ?? null;
                    return true;
                }),
            };
            return obj;
        };

        const provider = {
            GetEntityObject: vi.fn(async (entityName: string) => {
                if (entityName === 'MJ: Notetaker Sessions') {
                    return makeSessionProxy({ ...dbRow });
                }
                return {
                    ID: entityName === 'MJ: Transcripts' ? TRANSCRIPT_ID : RUN_ID,
                    Load: vi.fn().mockResolvedValue(true),
                    Save: vi.fn().mockResolvedValue(true),
                    Delete: vi.fn().mockResolvedValue(true),
                };
            }),
            RunView: vi.fn(async (params: { EntityName: string; ExtraFilter?: string }) => {
                if (params.EntityName === 'MJ: Notetaker Recording Shards') {
                    if (params.ExtraFilter?.includes("AudioChannel = 'Mic'")) {
                        return {
                            Success: true,
                            Results: [{ ID: 'sh-mic-0', AudioChannel: 'Mic', ShardIndex: 0, Data: 'AAAA', Delete: vi.fn().mockResolvedValue(true) }],
                        };
                    }
                    if (!params.ExtraFilter?.includes('AudioChannel')) {
                        // Simulate GenerateEnhancedNotes racing in and completing right as post-commit shard purge runs!
                        dbRow.Status = 'Completed';
                        dbRow.ConfigurationJSON = JSON.stringify({ enhancedNotesCompleted: true });
                        return {
                            Success: true,
                            Results: [{ ID: 'sh-mic-0', AudioChannel: 'Mic', ShardIndex: 0, Data: 'AAAA', Delete: vi.fn().mockResolvedValue(true) }],
                        };
                    }
                }
                return { Success: true, Results: [] };
            }),
        } as Partial<IMetadataProvider> as IMetadataProvider;

        const nt = new StandardNotetaker({
            Provider: provider,
            Now: () => new Date('2026-12-08T10:15:00Z'),
            DecodeChannelShards: async () => ({ Wav: makePcm16Wav(16_000, 1, 2500), DurationMs: 1_000 }),
            SpeechToText: {
                TranscribeAudio: async () => ({
                    Success: true,
                    Transcript: 'Hello world',
                    Segments: [{ StartMs: 0, EndMs: 500, Text: 'Hello world', IsFinal: true }],
                }),
            },
        });

        await nt.FinalizeAndTranscribe(SESSION_ID, makeUser(OWNER_ID, 'Alice'));
        // Concurrent Completed status and ConfigurationJSON MUST NOT be reverted back to Enhancing / null!
        expect(dbRow.Status).toBe('Completed');
        expect(dbRow.ConfigurationJSON).toBe(JSON.stringify({ enhancedNotesCompleted: true }));
        expect(dbRow.ShardsPurgedAt).toBeInstanceOf(Date);
    });
});
