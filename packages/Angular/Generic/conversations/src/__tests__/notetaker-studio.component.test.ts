// Angular components in this package are partial-compiled — load the JIT compiler first.
import '@angular/compiler';
import { describe, expect, it, vi } from 'vitest';
import type { IMetadataProvider, IRemoteOperationProvider, RemoteOpResult, RunViewResult } from '@memberjunction/core';
import type {
    MJNotetakerNoteEntity,
    MJNotetakerSessionEntity,
    MJNotetakerTemplateEntity,
    MJTranscriptEntity,
    MJTranscriptSegmentEntity,
} from '@memberjunction/core-entities';
import { EncodeRecordingShard } from '@memberjunction/ai-core-plus';
import type { IBrowserNotetakerMediaHost } from '@memberjunction/realtime-runtime';
import { createHash } from 'node:crypto';
import { NotetakerStudioComponent } from '../lib/notetaker/notetaker-studio.component';
import { NOTETAKER_ENTITY_NAMES, NOTETAKER_REMOTE_OP_KEYS } from '../lib/notetaker/notetaker-types';

type MockProvider = IMetadataProvider &
    IRemoteOperationProvider & {
        RunView: ReturnType<typeof vi.fn>;
        GetEntityObject: ReturnType<typeof vi.fn>;
        RouteOperation: ReturnType<typeof vi.fn>;
    };

function createStudioInstance(provider: MockProvider): NotetakerStudioComponent {
    const comp = Object.create(NotetakerStudioComponent.prototype) as NotetakerStudioComponent;
    // Initialize field defaults matching Angular class instantiation
    Object.assign(comp, {
        cdr: { markForCheck: vi.fn() },
        Provider: provider,
        _selectedSessionID: null,
        isInitialized: false,
        isDestroyed: false,
        MediaHostFactory: null,
        SessionSelected: { emit: vi.fn() },
        ArtifactOpenRequested: { emit: vi.fn() },
        StudioStateChanged: { emit: vi.fn() },
        Sessions: [],
        Templates: [],
        SessionSearchQuery: '',
        IsLoadingSessions: false,
        ErrorMessage: null,
        StatusBannerMessage: null,
        Mode: 'setup',
        ActiveDetailTab: 'notes',
        SelectedSession: null,
        SelectedTranscript: null,
        TranscriptSegments: [],
        TranscriptSearchQuery: '',
        SessionNotes: [],
        ActiveNoteID: null,
        DetailAnchors: [],
        IsLoadingDetail: false,
        DraftTitle: '',
        DraftTemplateID: null,
        DraftAudioSourceMode: 'mic-only',
        DraftDisclosureMethod: 'Spoken Notice Confirmed By Owner',
        DraftDisclosureNoticeText: 'Participants notified verbally.',
        DisclosureConfirmed: false,
        disclosureTextCustomized: false,
        IsStartingRecording: false,
        IsStoppingRecording: false,
        IsTranscribing: false,
        IsRecording: false,
        ActiveRecordingSessionID: null,
        ActiveRecordingTitle: '',
        ActiveAudioModeLabel: 'Microphone Only',
        TabFallbackNotice: null,
        ElapsedMs: 0,
        AudioLevelPercent: 0,
        UploadedShardCount: 0,
        LastShardError: null,
        LiveScratchpadMarkdown: '',
        QuickAnchorText: '',
        IsPinningAnchor: false,
        LiveAnchors: [],
        EnhanceTemplateID: null,
        EnhanceNoteKind: 'Enhanced',
        IsGeneratingNotes: false,
        IsPublishingArtifact: false,
        IsEditingScratchpad: false,
        EditableScratchpadDraft: '',
        IsSavingScratchpad: false,
        PublishedArtifactBanner: null,
        activeTransport: null,
        activeMediaHost: null,
        captureSession: null,
        recordingStartedAtMs: null,
        elapsedTimer: null,
    });
    return comp;
}

function makeFakeSession(overrides: Partial<MJNotetakerSessionEntity> = {}): MJNotetakerSessionEntity {
    return {
        ID: '11111111-1111-1111-1111-111111111111',
        Title: 'Sprint Planning',
        Status: 'Completed',
        CaptureSurface: 'Web',
        TemplateID: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
        TranscriptID: '44444444-4444-4444-4444-444444444444',
        DurationMs: 120_000,
        ScratchpadMarkdown: 'Initial note',
        ScratchpadAnchorsJSONObject: [{ anchorId: 'a1', charOffset: 0, timestampMs: 10_000 }],
        ErrorMessage: null,
        __mj_CreatedAt: new Date('2026-12-08T10:00:00.000Z'),
        Load: vi.fn(async () => true),
        Save: vi.fn(async () => true),
        ...overrides,
    } as unknown as MJNotetakerSessionEntity;
}

describe('NotetakerStudioComponent state transitions', () => {
    it('enforces mandatory disclosure before starting, streams shards, pins anchors, transcribes, enhances, and publishes MJ Docs', async () => {
        const sessionId = '11111111-1111-1111-1111-111111111111';
        const templateId = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
        const transcriptId = '44444444-4444-4444-4444-444444444444';
        const noteId = '66666666-6666-6666-6666-666666666666';
        const artifactId = '77777777-7777-7777-7777-777777777777';

        const shardBytes = EncodeRecordingShard({
            ShardIndex: 0,
            StartSample: 0,
            SampleCount: 960,
            PacketCount: 1,
            Packets: [new Uint8Array([0x48, 0x01, 0x02])],
        });
        const shardHash = createHash('sha256').update(shardBytes).digest('hex');

        const fakeSession = makeFakeSession({ ID: sessionId, Status: 'Enhancing', TemplateID: templateId, TranscriptID: transcriptId });
        const fakeTemplate = {
            ID: templateId,
            Name: 'Executive Sync',
            Scope: 'System',
            Description: 'Decisions and action items',
            IsDefault: true,
            ScratchpadPlaceholderMarkdown: '## Agenda\n',
        } as unknown as MJNotetakerTemplateEntity;
        const fakeNote = {
            ID: noteId,
            NotetakerSessionID: sessionId,
            Kind: 'Enhanced',
            Title: 'Sprint Planning',
            MarkdownBody: '# Summary\n- Launch confirmed',
            VersionNumber: 1,
            IsCurrent: true,
            ArtifactID: null as string | null,
        } as unknown as MJNotetakerNoteEntity;
        const fakeSegment = {
            ID: 'seg-1',
            Sequence: 0,
            StartMs: 5_000,
            EndMs: 12_000,
            AudioChannel: 'Mic',
            SpeakerLabel: 'Host',
            SpeakerKey: 'MIC_OWNER',
            Text: 'Let us confirm the Friday launch.',
        } as unknown as MJTranscriptSegmentEntity;
        const fakeTranscript = {
            ID: transcriptId,
            ActiveTranscriptionRunID: 'run-1',
            SegmentCount: 1,
            WordCount: 6,
            Load: vi.fn(async () => true),
        } as unknown as MJTranscriptEntity;

        let notesCreated = false;
        const provider = {
            CurrentUser: { ID: '22222222-2222-2222-2222-222222222222', Name: 'Host' },
            RunView: vi.fn(async (params: { EntityName: string }): Promise<RunViewResult> => {
                if (params.EntityName === NOTETAKER_ENTITY_NAMES.SESSIONS) {
                    return { Success: true, Results: [fakeSession], RowCount: 1, TotalRowCount: 1 } as unknown as RunViewResult;
                }
                if (params.EntityName === NOTETAKER_ENTITY_NAMES.TEMPLATES) {
                    return { Success: true, Results: [fakeTemplate], RowCount: 1, TotalRowCount: 1 } as unknown as RunViewResult;
                }
                if (params.EntityName === NOTETAKER_ENTITY_NAMES.NOTES) {
                    return { Success: true, Results: notesCreated ? [fakeNote] : [], RowCount: notesCreated ? 1 : 0, TotalRowCount: notesCreated ? 1 : 0 } as unknown as RunViewResult;
                }
                if (params.EntityName === NOTETAKER_ENTITY_NAMES.TRANSCRIPT_SEGMENTS) {
                    return { Success: true, Results: [fakeSegment], RowCount: 1, TotalRowCount: 1 } as unknown as RunViewResult;
                }
                return { Success: true, Results: [], RowCount: 0, TotalRowCount: 0 } as unknown as RunViewResult;
            }),
            GetEntityObject: vi.fn(async (entityName: string) => {
                if (entityName === NOTETAKER_ENTITY_NAMES.SESSIONS) {
                    return fakeSession;
                }
                return fakeTranscript;
            }),
            RouteOperation: vi.fn(async (key: string): Promise<RemoteOpResult<unknown>> => {
                switch (key) {
                    case NOTETAKER_REMOTE_OP_KEYS.START_SESSION:
                        return {
                            Success: true,
                            Output: {
                                SessionID: sessionId,
                                OwnerUserID: '22222222-2222-2222-2222-222222222222',
                                Status: 'Recording',
                                DisclosureMethod: 'Spoken Notice Confirmed By Owner',
                                DisclosurePostedAt: '2026-12-08T09:59:00.000Z',
                                StartedAt: '2026-12-08T10:00:00.000Z',
                                AudioRetentionPolicy: 'Delete After Transcription',
                                VisibilityScope: 'Private',
                            },
                        };
                    case NOTETAKER_REMOTE_OP_KEYS.INGEST_SHARD:
                        return {
                            Success: true,
                            Output: { ShardID: 'shard-1', ShardIndex: 0, Sha256: shardHash, Deduplicated: false },
                        };
                    case NOTETAKER_REMOTE_OP_KEYS.APPEND_SCRATCHPAD_ANCHOR:
                        return {
                            Success: true,
                            Output: { anchorId: 'anchor-live-1', charOffset: 10, timestampMs: 8_000 },
                        };
                    case NOTETAKER_REMOTE_OP_KEYS.FINALIZE_AND_TRANSCRIBE:
                        return {
                            Success: true,
                            Output: {
                                SessionID: sessionId,
                                TranscriptID: transcriptId,
                                TranscriptionRunID: 'run-1',
                                SegmentCount: 1,
                                WordCount: 6,
                                DurationMs: 12_000,
                                DiarizationMethod: 'SingleSpeaker',
                                ShardsPurgedCount: 1,
                                AudioFileID: null,
                            },
                        };
                    case NOTETAKER_REMOTE_OP_KEYS.GENERATE_ENHANCED_NOTES:
                        notesCreated = true;
                        return {
                            Success: true,
                            Output: {
                                NoteID: noteId,
                                VersionNumber: 1,
                                MarkdownBody: fakeNote.MarkdownBody,
                                Citations: [],
                                AIPromptRunID: null,
                                ScratchpadPreserved: true,
                                TranscriptTruncated: false,
                            },
                        };
                    case NOTETAKER_REMOTE_OP_KEYS.PUBLISH_NOTE_TO_ARTIFACT:
                        fakeNote.ArtifactID = artifactId;
                        return {
                            Success: true,
                            Output: {
                                NoteID: noteId,
                                ArtifactID: artifactId,
                                DelegateEntityID: 'entity-1',
                                DelegateRecordID: sessionId,
                            },
                        };
                    default:
                        return { Success: false, ErrorMessage: 'Unexpected op' };
                }
            }),
        } as unknown as MockProvider;

        const studio = createStudioInstance(provider);
        let shardSink: ((track: 'Mic' | 'System' | 'Mixed', bytes: Uint8Array, recordedAt: Date) => Promise<void> | void) | null = null;
        const stopSpy = vi.fn(async () => undefined);
        studio.MediaHostFactory = (): IBrowserNotetakerMediaHost => ({
            RequestTracks: vi.fn(async () => ({ MicAvailable: true, TabAudioAvailable: false })),
            Start: vi.fn(async (cb) => {
                shardSink = cb;
            }),
            Pause: vi.fn(async () => undefined),
            Resume: vi.fn(async () => undefined),
            Stop: stopSpy,
        });

        // Initial load populates templates & sessions
        await studio.ngOnInit();
        expect(studio.Templates).toHaveLength(1);
        expect(studio.DraftTemplateID).toBe(templateId);

        // Disclosure gate blocks starting until confirmed
        expect(studio.CanStartRecording).toBe(false);
        studio.DisclosureConfirmed = true;
        expect(studio.CanStartRecording).toBe(true);

        // Start recording -> transitions to recording mode and loads template starter
        studio.DraftTitle = 'Sprint Planning';
        await studio.StartRecording();
        expect(studio.Mode).toBe('recording');
        expect(studio.IsRecording).toBe(true);
        expect(studio.LiveScratchpadMarkdown).toBe('## Agenda\n');

        // Emit one shard -> increments UploadedShardCount
        await shardSink!('Mic', shardBytes, new Date('2026-12-08T10:00:05.000Z'));
        expect(studio.UploadedShardCount).toBe(1);

        // Pin timestamp anchor
        studio.QuickAnchorText = 'Confirm Friday launch';
        await studio.PinScratchpadAnchor();
        expect(studio.LiveAnchors).toHaveLength(1);
        expect(studio.LiveAnchors[0].NoteLine).toBe('Confirm Friday launch');
        expect(studio.LiveScratchpadMarkdown).toContain('Confirm Friday launch');

        // Stop & Transcribe -> transitions to detail mode with transcript
        await studio.StopAndTranscribe();
        expect(stopSpy).toHaveBeenCalledTimes(1);
        expect(studio.IsRecording).toBe(false);
        expect(studio.Mode).toBe('detail');
        expect(studio.TranscriptSegments).toHaveLength(1);

        // Generate Enhanced Notes -> loads note & switches to notes tab
        await studio.GenerateEnhancedNotes();
        expect(studio.ActiveDetailTab).toBe('notes');
        expect(studio.CurrentNote?.ID).toBe(noteId);

        // Publish as MJ Doc -> populates banner and emits ArtifactOpenRequested on click
        await studio.PublishCurrentNoteToArtifact();
        expect(studio.PublishedArtifactBanner?.ArtifactID).toBe(artifactId);
        studio.RequestOpenPublishedArtifact(artifactId, noteId, 'Sprint Planning');
        expect(studio.ArtifactOpenRequested.emit).toHaveBeenCalledWith(
            expect.objectContaining({ ArtifactID: artifactId, NoteID: noteId }),
        );

        studio.ngOnDestroy();
    });
});
