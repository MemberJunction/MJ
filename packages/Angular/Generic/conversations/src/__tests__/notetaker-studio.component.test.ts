// Angular components in this package are partial-compiled — load the JIT compiler first.
import '@angular/compiler';
import { describe, expect, it, vi } from 'vitest';
import type { IMetadataProvider, IRemoteOperationProvider, RemoteOpResult, RunViewResult } from '@memberjunction/core';
import {
    UserInfoEngine,
    type MJNotetakerNoteEntity,
    type MJNotetakerSessionEntity,
    type MJNotetakerTemplateEntity,
    type MJTranscriptEntity,
    type MJTranscriptSegmentEntity,
} from '@memberjunction/core-entities';
import { EncodeRecordingShard } from '@memberjunction/ai-core-plus';
import type { IBrowserNotetakerMediaHost } from '@memberjunction/realtime-runtime';
import { createHash } from 'node:crypto';
import {
    NOTETAKER_LAYOUT_PREF_KEY,
    NOTETAKER_LEFT_RAIL_DEFAULT_WIDTH_PX,
    NOTETAKER_LEFT_RAIL_MAX_WIDTH_PX,
    NOTETAKER_LEFT_RAIL_MIN_WIDTH_PX,
    NOTETAKER_SCRATCHPAD_DEFAULT_WIDTH_PCT,
    NOTETAKER_SCRATCHPAD_MAX_WIDTH_PCT,
    NOTETAKER_SCRATCHPAD_MIN_WIDTH_PCT,
} from '../lib/notetaker/notetaker-layout-prefs';
import { NotetakerStudioComponent } from '../lib/notetaker/notetaker-studio.component';
import { NOTETAKER_ENTITY_NAMES, NOTETAKER_REMOTE_OP_KEYS } from '../lib/notetaker/notetaker-types';

type MockProvider = IMetadataProvider &
    IRemoteOperationProvider & {
        RunView: ReturnType<typeof vi.fn>;
        GetEntityObject: ReturnType<typeof vi.fn>;
        RouteOperation: ReturnType<typeof vi.fn>;
    };

const OWNER_USER_ID = '22222222-2222-2222-2222-222222222222';
const OTHER_USER_ID = '99999999-9999-9999-9999-999999999999';

function createStudioInstance(provider: MockProvider): NotetakerStudioComponent {
    const comp = Object.create(NotetakerStudioComponent.prototype) as NotetakerStudioComponent;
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
        LeftRailMinWidthPx: NOTETAKER_LEFT_RAIL_MIN_WIDTH_PX,
        LeftRailMaxWidthPx: NOTETAKER_LEFT_RAIL_MAX_WIDTH_PX,
        ScratchpadMinWidthPct: NOTETAKER_SCRATCHPAD_MIN_WIDTH_PCT,
        ScratchpadMaxWidthPct: NOTETAKER_SCRATCHPAD_MAX_WIDTH_PCT,
        LeftRailCollapsed: false,
        LeftRailWidthPx: NOTETAKER_LEFT_RAIL_DEFAULT_WIDTH_PX,
        ScratchpadWidthPct: NOTETAKER_SCRATCHPAD_DEFAULT_WIDTH_PCT,
        ActiveResizeHandle: null,
        layoutUserModified: false,
        activeMouseMoveListener: null,
        activeMouseUpListener: null,
        previousBodyUserSelect: null,
        previousBodyCursor: null,
    });
    return comp;
}

function makeFakeSession(overrides: Partial<MJNotetakerSessionEntity> = {}): MJNotetakerSessionEntity {
    return {
        ID: '11111111-1111-1111-1111-111111111111',
        OwnerUserID: OWNER_USER_ID,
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

describe('NotetakerStudioComponent state transitions and audit invariants', () => {
    it('enforces mandatory disclosure, syncs scratchpad before anchor, streams shards, transcribes, enhances, and publishes MJ Docs', async () => {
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

        const fakeSession = makeFakeSession({
            ID: sessionId,
            Status: 'Enhancing',
            TemplateID: templateId,
            TranscriptID: transcriptId,
            ScratchpadMarkdown: '',
        });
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
            Status: 'Ready',
            ActiveTranscriptionRunID: 'run-1',
            SegmentCount: 1,
            WordCount: 6,
            Load: vi.fn(async () => true),
        } as unknown as MJTranscriptEntity;

        const callOrder: string[] = [];
        (fakeSession.Save as ReturnType<typeof vi.fn>).mockImplementation(async () => {
            callOrder.push(`session.Save(${fakeSession.ScratchpadMarkdown})`);
            return true;
        });

        let notesCreated = false;
        const provider = {
            CurrentUser: { ID: OWNER_USER_ID, Name: 'Host' },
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
                callOrder.push(`op:${key}`);
                switch (key) {
                    case NOTETAKER_REMOTE_OP_KEYS.START_SESSION:
                        return {
                            Success: true,
                            Output: {
                                SessionID: sessionId,
                                OwnerUserID: OWNER_USER_ID,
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
                        fakeSession.ScratchpadMarkdown = `${fakeSession.ScratchpadMarkdown ?? ''}Confirm Friday launch`;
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

        await studio.ngOnInit();
        expect(studio.CanStartRecording).toBe(false);
        studio.DisclosureConfirmed = true;
        studio.DraftTitle = 'Sprint Planning';
        await studio.StartRecording();
        expect(studio.Mode).toBe('recording');

        await shardSink!('Mic', shardBytes, new Date('2026-12-08T10:00:05.000Z'));
        expect(studio.UploadedShardCount).toBe(1);

        // Pin timestamp anchor MUST persist current live scratchpad BEFORE calling AppendScratchpadAnchor
        studio.QuickAnchorText = 'Confirm Friday launch';
        await studio.PinScratchpadAnchor();
        const saveIdx = callOrder.indexOf('session.Save(## Agenda\n)');
        const anchorIdx = callOrder.indexOf(`op:${NOTETAKER_REMOTE_OP_KEYS.APPEND_SCRATCHPAD_ANCHOR}`);
        expect(saveIdx).toBeGreaterThan(-1);
        expect(anchorIdx).toBeGreaterThan(saveIdx);

        await studio.StopAndTranscribe();
        expect(stopSpy).toHaveBeenCalledTimes(1);
        expect(studio.Mode).toBe('detail');
        expect(studio.IsSelectedSessionOwner).toBe(true);
        expect(studio.CanGenerateNotesForSelected).toBe(true);

        // Clearing scratchpad to '' MUST persist (not silently no-op)
        studio.BeginEditScratchpad();
        studio.EditableScratchpadDraft = '';
        await studio.SaveEditedScratchpad();
        expect(fakeSession.ScratchpadMarkdown).toBe('');

        await studio.GenerateEnhancedNotes();
        expect(studio.CurrentNote?.ID).toBe(noteId);

        await studio.PublishCurrentNoteToArtifact();
        expect(studio.PublishedArtifactBanner?.ArtifactID).toBe(artifactId);
        studio.RequestOpenPublishedArtifact(artifactId, noteId, 'Sprint Planning');
        expect(studio.ArtifactOpenRequested.emit).toHaveBeenCalledWith(
            expect.objectContaining({ ArtifactID: artifactId, NoteID: noteId }),
        );

        studio.ngOnDestroy();
    });

    it('blocks FinalizeAndTranscribe when terminal shard upload fails during Stop()', async () => {
        const sessionId = '11111111-1111-1111-1111-111111111111';
        const fakeSession = makeFakeSession({ ID: sessionId, Status: 'Recording', TranscriptID: null });
        const routeOp = vi.fn(async (key: string): Promise<RemoteOpResult<unknown>> => {
            if (key === NOTETAKER_REMOTE_OP_KEYS.START_SESSION) {
                return {
                    Success: true,
                    Output: {
                        SessionID: sessionId,
                        OwnerUserID: OWNER_USER_ID,
                        Status: 'Recording',
                        DisclosureMethod: 'Spoken Notice Confirmed By Owner',
                        DisclosurePostedAt: '2026-12-08T09:59:00.000Z',
                        StartedAt: '2026-12-08T10:00:00.000Z',
                        AudioRetentionPolicy: 'Delete After Transcription',
                        VisibilityScope: 'Private',
                    },
                };
            }
            return { Success: true, Output: {} };
        });

        const provider = {
            CurrentUser: { ID: OWNER_USER_ID, Name: 'Host' },
            RunView: vi.fn(async () => ({ Success: true, Results: [fakeSession], RowCount: 1, TotalRowCount: 1 })),
            GetEntityObject: vi.fn(async () => fakeSession),
            RouteOperation: routeOp,
        } as unknown as MockProvider;

        const studio = createStudioInstance(provider);
        studio.MediaHostFactory = (): IBrowserNotetakerMediaHost => ({
            RequestTracks: vi.fn(async () => ({ MicAvailable: true, TabAudioAvailable: false })),
            Start: vi.fn(async () => undefined),
            Pause: vi.fn(async () => undefined),
            Resume: vi.fn(async () => undefined),
            Stop: vi.fn(async () => {
                throw new Error('Failed to upload 1 recording shard(s): 503');
            }),
        });

        studio.DisclosureConfirmed = true;
        await studio.StartRecording();
        await studio.StopAndTranscribe();

        expect(studio.ErrorMessage).toContain('Failed to upload 1 recording shard(s)');
        expect(studio.IsFinalizing).toBe(false);
        expect(studio.IsStoppingRecording).toBe(false);
        expect(studio.IsTranscribing).toBe(false);
        expect(studio.IsRecording).toBe(false);
        expect(studio.StatusBannerMessage).toBeNull();
        expect(studio.Mode).toBe('detail');
        const finalizeCalled = routeOp.mock.calls.some(
            (call) => call[0] === NOTETAKER_REMOTE_OP_KEYS.FINALIZE_AND_TRANSCRIBE,
        );
        expect(finalizeCalled).toBe(false);
    });

    it('recovers cleanly from stuck finalizing state into setup mode when Stop() fails AND post-failure session reload fails', async () => {
        const sessionId = '11111111-1111-1111-1111-111111111111';
        const provider = {
            CurrentUser: { ID: OWNER_USER_ID, Name: 'Host' },
            RunView: vi.fn(async () => {
                throw new Error('Backend temporarily unreachable');
            }),
            GetEntityObject: vi.fn(async () => {
                throw new Error('Backend temporarily unreachable');
            }),
            RouteOperation: vi.fn(async () => ({
                Success: true,
                Output: {
                    SessionID: sessionId,
                    OwnerUserID: OWNER_USER_ID,
                    Status: 'Recording',
                    DisclosureMethod: 'Spoken Notice Confirmed By Owner',
                    DisclosurePostedAt: '2026-12-08T09:59:00.000Z',
                    StartedAt: '2026-12-08T10:00:00.000Z',
                    AudioRetentionPolicy: 'Delete After Transcription',
                    VisibilityScope: 'Private',
                },
            })),
        } as unknown as MockProvider;

        const studio = createStudioInstance(provider);
        studio.MediaHostFactory = (): IBrowserNotetakerMediaHost => ({
            RequestTracks: vi.fn(async () => ({ MicAvailable: true, TabAudioAvailable: false })),
            Start: vi.fn(async () => undefined),
            Pause: vi.fn(async () => undefined),
            Resume: vi.fn(async () => undefined),
            Stop: vi.fn(async () => {
                throw new Error('Failed to upload 1 recording shard(s): Gateway Timeout');
            }),
        });

        studio.DisclosureConfirmed = true;
        await studio.StartRecording();
        await studio.StopAndTranscribe();

        // Must NEVER be stuck in Finalizing..., never keep "Flushing final audio shards...",
        // and never remain stranded in dead 'recording' mode.
        expect(studio.IsFinalizing).toBe(false);
        expect(studio.IsStoppingRecording).toBe(false);
        expect(studio.IsTranscribing).toBe(false);
        expect(studio.IsRecording).toBe(false);
        expect(studio.StatusBannerMessage).toBeNull();
        expect(studio.Mode).toBe('setup');
        expect(studio.ErrorMessage).toContain('Gateway Timeout');
    });

    it('supports collapsible/resizable left rail, resizable scratchpad, keyboard + drag bounds, and UserInfoEngine persistence', async () => {
        const stored = new Map<string, string>();
        stored.set(
            NOTETAKER_LAYOUT_PREF_KEY,
            JSON.stringify({ LeftRailCollapsed: true, LeftRailWidthPx: 340, ScratchpadWidthPct: 68 }),
        );

        const getSettingSpy = vi
            .spyOn(UserInfoEngine.Instance, 'GetSetting')
            .mockImplementation((key: string) => stored.get(key));
        const setSettingSpy = vi
            .spyOn(UserInfoEngine.Instance, 'SetSettingDebounced')
            .mockImplementation((key: string, value: string) => {
                stored.set(key, value);
            });
        const loadedSpy = vi.spyOn(UserInfoEngine.Instance, 'Loaded', 'get').mockReturnValue(true);

        const provider = {
            CurrentUser: { ID: OWNER_USER_ID, Name: 'Host' },
            RunView: vi.fn(async () => ({ Success: true, Results: [], RowCount: 0, TotalRowCount: 0 })),
            GetEntityObject: vi.fn(),
            RouteOperation: vi.fn(),
        } as unknown as MockProvider;

        try {
            const studio = createStudioInstance(provider);
            await studio.ngOnInit();

            // Restores persisted preferences from UserInfoEngine
            expect(studio.LeftRailCollapsed).toBe(true);
            expect(studio.LeftRailWidthPx).toBe(340);
            expect(studio.ScratchpadWidthPct).toBe(68);

            // Toggle left rail expands and persists
            studio.ToggleLeftRail();
            expect(studio.LeftRailCollapsed).toBe(false);
            expect(setSettingSpy).toHaveBeenLastCalledWith(
                NOTETAKER_LAYOUT_PREF_KEY,
                JSON.stringify({ LeftRailCollapsed: false, LeftRailWidthPx: 340, ScratchpadWidthPct: 68 }),
            );

            // Left rail clamping + keyboard + double-click reset
            studio.SetLeftRailWidth(100);
            expect(studio.LeftRailWidthPx).toBe(NOTETAKER_LEFT_RAIL_MIN_WIDTH_PX);
            studio.SetLeftRailWidth(900);
            expect(studio.LeftRailWidthPx).toBe(NOTETAKER_LEFT_RAIL_MAX_WIDTH_PX);
            studio.OnLeftRailSplitterKeydown({ key: 'Home', preventDefault: vi.fn() } as unknown as KeyboardEvent);
            expect(studio.LeftRailWidthPx).toBe(NOTETAKER_LEFT_RAIL_MIN_WIDTH_PX);
            studio.ResetLeftRailWidth();
            expect(studio.LeftRailWidthPx).toBe(NOTETAKER_LEFT_RAIL_DEFAULT_WIDTH_PX);

            // Scratchpad clamping + keyboard + double-click reset
            studio.SetScratchpadWidthPct(10);
            expect(studio.ScratchpadWidthPct).toBe(NOTETAKER_SCRATCHPAD_MIN_WIDTH_PCT);
            studio.SetScratchpadWidthPct(99);
            expect(studio.ScratchpadWidthPct).toBe(NOTETAKER_SCRATCHPAD_MAX_WIDTH_PCT);
            studio.OnScratchpadSplitterKeydown({ key: 'ArrowLeft', preventDefault: vi.fn() } as unknown as KeyboardEvent);
            expect(studio.ScratchpadWidthPct).toBe(NOTETAKER_SCRATCHPAD_MAX_WIDTH_PCT - 2);
            studio.ResetScratchpadWidth();
            expect(studio.ScratchpadWidthPct).toBe(NOTETAKER_SCRATCHPAD_DEFAULT_WIDTH_PCT);

            // Mouse drag resize with window listeners + clean mouseup / ngOnDestroy teardown
            const listeners = new Map<string, Set<EventListener>>();
            const originalWindow = globalThis.window;
            const fakeWindow = {
                addEventListener: vi.fn((type: string, fn: EventListener) => {
                    const set = listeners.get(type) ?? new Set<EventListener>();
                    set.add(fn);
                    listeners.set(type, set);
                }),
                removeEventListener: vi.fn((type: string, fn: EventListener) => {
                    listeners.get(type)?.delete(fn);
                }),
            };
            Object.defineProperty(globalThis, 'window', { value: fakeWindow, configurable: true });
            try {
                studio.OnLeftRailResizeStart({
                    button: 0,
                    clientX: 300,
                    preventDefault: vi.fn(),
                } as unknown as MouseEvent);
                expect(studio.ActiveResizeHandle).toBe('left-rail');
                for (const fn of listeners.get('mousemove') ?? []) {
                    fn({ clientX: 350 } as unknown as Event);
                }
                expect(studio.LeftRailWidthPx).toBe(NOTETAKER_LEFT_RAIL_DEFAULT_WIDTH_PX + 50);
                for (const fn of listeners.get('mouseup') ?? []) {
                    fn({} as Event);
                }
                expect(studio.ActiveResizeHandle).toBeNull();
                expect(listeners.get('mousemove')?.size ?? 0).toBe(0);

                // Scratchpad drag resize computes delta against container width
                studio.RecordingBodyContainer = {
                    nativeElement: { getBoundingClientRect: () => ({ width: 1000 }) },
                } as unknown as typeof studio.RecordingBodyContainer;
                studio.OnScratchpadResizeStart(
                    { button: 0, clientX: 600, preventDefault: vi.fn() } as unknown as MouseEvent,
                    'recording',
                );
                expect(studio.ActiveResizeHandle).toBe('scratchpad');
                for (const fn of listeners.get('mousemove') ?? []) {
                    fn({ clientX: 700 } as unknown as Event);
                }
                expect(studio.ScratchpadWidthPct).toBe(NOTETAKER_SCRATCHPAD_DEFAULT_WIDTH_PCT + 10);

                // ngOnDestroy cleans up active drag listeners without waiting for mouseup
                studio.ngOnDestroy();
                expect(studio.ActiveResizeHandle).toBeNull();
                expect(listeners.get('mousemove')?.size ?? 0).toBe(0);
                expect(listeners.get('mouseup')?.size ?? 0).toBe(0);
            } finally {
                Object.defineProperty(globalThis, 'window', { value: originalWindow, configurable: true });
            }

            // Corrupt UserInfoEngine payload falls back gracefully to defaults
            stored.set(NOTETAKER_LAYOUT_PREF_KEY, '{not-valid-json');
            const studio2 = createStudioInstance(provider);
            await studio2.ngOnInit();
            expect(studio2.LeftRailCollapsed).toBe(false);
            expect(studio2.LeftRailWidthPx).toBe(NOTETAKER_LEFT_RAIL_DEFAULT_WIDTH_PX);
            expect(studio2.ScratchpadWidthPct).toBe(NOTETAKER_SCRATCHPAD_DEFAULT_WIDTH_PCT);
        } finally {
            getSettingSpy.mockRestore();
            setSettingSpy.mockRestore();
            loadedSpy.mockRestore();
        }
    });

    it('disposes active media host if ngOnDestroy fires while StartRecording is awaiting', async () => {
        const stopSpy = vi.fn(async () => undefined);
        let resolveStart!: (res: { MicAvailable: boolean; TabAudioAvailable: boolean }) => void;
        const provider = {
            CurrentUser: { ID: OWNER_USER_ID, Name: 'Host' },
            RunView: vi.fn(async () => ({ Success: true, Results: [], RowCount: 0, TotalRowCount: 0 })),
            GetEntityObject: vi.fn(),
            RouteOperation: vi.fn(async () => ({
                Success: true,
                Output: {
                    SessionID: '11111111-1111-1111-1111-111111111111',
                    OwnerUserID: OWNER_USER_ID,
                    Status: 'Recording',
                    DisclosureMethod: 'Spoken Notice Confirmed By Owner',
                    DisclosurePostedAt: '2026-12-08T09:59:00.000Z',
                    StartedAt: '2026-12-08T10:00:00.000Z',
                    AudioRetentionPolicy: 'Delete After Transcription',
                    VisibilityScope: 'Private',
                },
            })),
        } as unknown as MockProvider;

        const studio = createStudioInstance(provider);
        studio.MediaHostFactory = (): IBrowserNotetakerMediaHost => ({
            RequestTracks: vi.fn(
                () =>
                    new Promise<{ MicAvailable: boolean; TabAudioAvailable: boolean }>((resolve) => {
                        resolveStart = resolve;
                    }),
            ),
            Start: vi.fn(async () => undefined),
            Pause: vi.fn(async () => undefined),
            Resume: vi.fn(async () => undefined),
            Stop: stopSpy,
        });

        studio.DisclosureConfirmed = true;
        const startPromise = studio.StartRecording();
        // Destroy component while StartRecording is mid-flight
        studio.ngOnDestroy();
        resolveStart({ MicAvailable: true, TabAudioAvailable: false });
        await startPromise;

        expect(studio.IsRecording).toBe(false);
        expect(stopSpy).toHaveBeenCalled();
    });

    it('stops and disposes the media host even when scratchpad save fails during StopAndTranscribe', async () => {
        const sessionId = '11111111-1111-1111-1111-111111111111';
        const fakeSession = makeFakeSession({
            ID: sessionId,
            Status: 'Recording',
            TranscriptID: null,
            ScratchpadMarkdown: '',
        });
        (fakeSession.Save as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('Scratchpad write timeout'));

        const routeOp = vi.fn(async (key: string): Promise<RemoteOpResult<unknown>> => {
            if (key === NOTETAKER_REMOTE_OP_KEYS.START_SESSION) {
                return {
                    Success: true,
                    Output: {
                        SessionID: sessionId,
                        OwnerUserID: OWNER_USER_ID,
                        Status: 'Recording',
                        DisclosureMethod: 'Spoken Notice Confirmed By Owner',
                        DisclosurePostedAt: '2026-12-08T09:59:00.000Z',
                        StartedAt: '2026-12-08T10:00:00.000Z',
                        AudioRetentionPolicy: 'Delete After Transcription',
                        VisibilityScope: 'Private',
                    },
                };
            }
            return { Success: true, Output: {} };
        });

        const provider = {
            CurrentUser: { ID: OWNER_USER_ID, Name: 'Host' },
            RunView: vi.fn(async () => ({ Success: true, Results: [fakeSession], RowCount: 1, TotalRowCount: 1 })),
            GetEntityObject: vi.fn(async () => fakeSession),
            RouteOperation: routeOp,
        } as unknown as MockProvider;

        const stopSpy = vi.fn(async () => undefined);
        const studio = createStudioInstance(provider);
        studio.MediaHostFactory = (): IBrowserNotetakerMediaHost => ({
            RequestTracks: vi.fn(async () => ({ MicAvailable: true, TabAudioAvailable: false })),
            Start: vi.fn(async () => undefined),
            Pause: vi.fn(async () => undefined),
            Resume: vi.fn(async () => undefined),
            Stop: stopSpy,
        });

        studio.DisclosureConfirmed = true;
        await studio.StartRecording();
        studio.LiveScratchpadMarkdown = 'Unsaved meeting note';
        await studio.StopAndTranscribe();

        // Stop() runs BEFORE scratchpad save, AND disposeActiveMediaHost() runs in catch
        expect(stopSpy).toHaveBeenCalled();
        expect(studio.IsRecording).toBe(false);
        expect(studio.ErrorMessage).toContain('Scratchpad write timeout');
        const finalizeCalled = routeOp.mock.calls.some(
            (call) => call[0] === NOTETAKER_REMOTE_OP_KEYS.FINALIZE_AND_TRANSCRIBE,
        );
        expect(finalizeCalled).toBe(false);
    });

    it('gates mutations for read-only non-owner viewers, requires Ready transcript, clears cancel selection, and handles invalid sessionId + detail query failures', async () => {
        const sharedSession = makeFakeSession({
            ID: '11111111-1111-1111-1111-111111111111',
            OwnerUserID: OTHER_USER_ID,
            Status: 'Completed',
        });
        const pendingTranscript = {
            ID: '44444444-4444-4444-4444-444444444444',
            Status: 'Processing',
            ActiveTranscriptionRunID: 'run-1',
            Load: vi.fn(async () => true),
        } as unknown as MJTranscriptEntity;

        const provider = {
            CurrentUser: { ID: OWNER_USER_ID, Name: 'Viewer' },
            RunView: vi.fn(async (params: { EntityName: string }) => {
                if (params.EntityName === NOTETAKER_ENTITY_NAMES.NOTES) {
                    return { Success: false, Results: [], ErrorMessage: 'Notes RLS denied' };
                }
                return { Success: true, Results: [], RowCount: 0, TotalRowCount: 0 };
            }),
            GetEntityObject: vi.fn(async (entityName: string) => {
                if (entityName === NOTETAKER_ENTITY_NAMES.TRANSCRIPTS) {
                    return pendingTranscript;
                }
                return sharedSession;
            }),
            RouteOperation: vi.fn(async () => ({
                Success: true,
                Output: {
                    SessionID: '33333333-3333-3333-3333-333333333333',
                    OwnerUserID: OWNER_USER_ID,
                    Status: 'Recording',
                    DisclosureMethod: 'Spoken Notice Confirmed By Owner',
                    DisclosurePostedAt: '2026-12-08T09:59:00.000Z',
                    StartedAt: '2026-12-08T10:00:00.000Z',
                    AudioRetentionPolicy: 'Delete After Transcription',
                    VisibilityScope: 'Private',
                },
            })),
        } as unknown as MockProvider;

        const studio = createStudioInstance(provider);

        // Non-owner session disables all mutation getters & surfaces detail query error
        await studio.SelectSession(sharedSession);
        expect(studio.IsSelectedSessionOwner).toBe(false);
        expect(studio.CanGenerateNotesForSelected).toBe(false);
        expect(studio.CanRetryTranscriptionForSelected).toBe(false);
        expect(studio.CanEditSelectedScratchpad).toBe(false);
        expect(studio.CanPublishCurrentNote).toBe(false);
        expect(studio.ErrorMessage).toContain('Notes RLS denied');

        // Even for owner, non-Ready transcript blocks CanGenerateNotesForSelected
        sharedSession.OwnerUserID = OWNER_USER_ID;
        expect(studio.IsSelectedSessionOwner).toBe(true);
        expect(studio.CanGenerateNotesForSelected).toBe(false);

        // Invalid ?sessionId= resets cleanly to setup with error message
        await studio.SelectSessionByID('not-a-valid-uuid');
        expect(studio.Mode).toBe('setup');
        expect(studio.SelectedSession).toBeNull();
        expect(studio.ErrorMessage).toContain('Invalid Notetaker session ID');

        // CancelActiveRecording clears SelectedSession and emits SessionSelected(null)
        studio.MediaHostFactory = (): IBrowserNotetakerMediaHost => ({
            RequestTracks: vi.fn(async () => ({ MicAvailable: true, TabAudioAvailable: false })),
            Start: vi.fn(async () => undefined),
            Pause: vi.fn(async () => undefined),
            Resume: vi.fn(async () => undefined),
            Stop: vi.fn(async () => undefined),
        });
        studio.DisclosureConfirmed = true;
        await studio.StartRecording();
        (studio.SessionSelected.emit as ReturnType<typeof vi.fn>).mockClear();
        await studio.CancelActiveRecording();
        expect(studio.Mode).toBe('setup');
        expect(studio.SelectedSession).toBeNull();
        expect(studio.SelectedSessionID).toBeNull();
        expect(studio.SessionSelected.emit).toHaveBeenCalledWith(
            expect.objectContaining({ SessionID: null }),
        );
    });
});
