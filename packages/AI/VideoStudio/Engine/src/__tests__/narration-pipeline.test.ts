import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SpeechAlignment, SpeechResult } from '@memberjunction/ai';
import { UserInfo } from '@memberjunction/core';
import {
    VIDEO_STUDIO_SPEC_VERSION,
    VideoGenerationSpec,
} from '@memberjunction/video-studio-core';

const {
    mockRunTextToSpeech,
    mockAiEngineState,
    mockStorageState,
    mockStorageEvaluator,
    mockWellKnownUserSource,
    mockLogError,
} = vi.hoisted(() => ({
    mockRunTextToSpeech: vi.fn(),
    mockAiEngineState: {
        Config: vi.fn().mockResolvedValue(undefined),
        Models: [] as Record<string, unknown>[],
        IsInferenceProvider: vi.fn((mv: { TypeID?: string }) => mv.TypeID === 'type-inference'),
    },
    mockStorageState: {
        Config: vi.fn().mockResolvedValue(undefined),
        HasStorageAccounts: true,
        ResolveStorageAccount: vi.fn((accountId?: string) => ({
            account: { ID: accountId ?? 'acc-default', Name: 'Default' },
            provider: { ID: 'prov-1', Name: 'Local', IsActive: true },
        })),
        RefreshAfterMiss: vi.fn().mockResolvedValue(undefined),
        UploadFile: vi.fn(),
    },
    mockStorageEvaluator: {
        UserCanAccessAccount: vi.fn().mockResolvedValue(true),
    },
    mockWellKnownUserSource: {
        GetSystemUser: vi.fn(),
    },
    mockLogError: vi.fn(),
}));

vi.mock('@memberjunction/ai-agents', () => ({
    ActiveAgentRunTreeRegistry: {
        Instance: {
            Find: () => undefined,
        },
    },
}));

vi.mock('@memberjunction/ai-prompts', () => {
    class MockAITextToSpeechRunner {
        public Provider?: unknown;
        public RunTextToSpeech = mockRunTextToSpeech;
    }
    return {
        AITextToSpeechRunner: MockAITextToSpeechRunner,
    };
});

vi.mock('@memberjunction/ai-engine-base', () => ({
    AIEngineBase: {
        get Instance() {
            return mockAiEngineState;
        },
    },
}));

vi.mock('@memberjunction/storage', () => ({
    FileStorageEngine: {
        get Instance() {
            return mockStorageState;
        },
    },
    StorageAccessEvaluator: {
        get Instance() {
            return mockStorageEvaluator;
        },
    },
}));

vi.mock('@memberjunction/core', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core')>();
    const artifactsEntity = {
        ID: 'F48D2341-8667-40BB-BCA8-87D7F80E16CD',
        Name: 'MJ: Artifacts',
        GetUserPermisions: () => ({ CanRead: true, CanCreate: true, CanUpdate: true, CanDelete: true }),
    };
    return {
        ...actual,
        Metadata: {
            ...actual.Metadata,
            Provider: {
                Entities: [artifactsEntity],
                EntityByName: (name: string) =>
                    name.trim().toLowerCase() === 'mj: artifacts' ? artifactsEntity : undefined,
            },
        },
        LogError: mockLogError,
        WellKnownUserSource: {
            get Instance() {
                return mockWellKnownUserSource;
            },
        },
    };
});

import {
    ResolveNarrationModelID,
    RunNarrationPipeline,
} from '../narration/narration-pipeline.js';

const fakeUser = { ID: 'user-001', Name: 'Test User' } as unknown as UserInfo;

function makeAlignmentForWord(word: string, startSec: number, endSec: number): SpeechAlignment {
    const chars = word.split('');
    const step = chars.length > 0 ? (endSec - startSec) / chars.length : 0;
    return {
        Characters: chars,
        StartSeconds: chars.map((_c, idx) => Number((startSec + idx * step).toFixed(3))),
        EndSeconds: chars.map((_c, idx) => Number((startSec + (idx + 1) * step).toFixed(3))),
    };
}

function makeBaseSpec(): VideoGenerationSpec {
    return {
        SpecVersion: VIDEO_STUDIO_SPEC_VERSION,
        Status: 'Storyboarded',
        Archetype: { Name: 'MetricStory' },
        Film: {
            OneSentence: 'Test narration pipeline.',
            Audience: 'Engineering',
            Purpose: 'Verification',
            DurationSeconds: 10,
            Formats: ['16:9'],
        },
        Assets: {
            Required: [],
            Approved: [],
            Generate: [],
            NeverInvent: [],
        },
        Style: {
            Palette: [],
            Typography: [],
            Composition: '',
            Pacing: { AvgSecondsBetweenChanges: 4, HoldRules: '' },
            MotionRules: [],
            Keep: [],
            Avoid: [],
            References: [],
        },
        Beats: [
            {
                Key: 'beat-1',
                Label: 'Beat 1',
                StartSeconds: 0,
                EndSeconds: 5,
                EntryState: 'Start',
                ExitState: 'End',
                Purpose: 'Intro',
                OnScreenText: ['{kpi.revenue}'],
                NarrationKey: 'line-1',
                DataRefs: ['kpi.revenue'],
                AssetRefs: [],
                LayoutNotes: { '16:9': 'Center' },
            },
            {
                Key: 'beat-2',
                Label: 'Beat 2',
                StartSeconds: 5,
                EndSeconds: 10,
                EntryState: 'Mid',
                ExitState: 'Done',
                Purpose: 'Outro',
                OnScreenText: ['Summary'],
                NarrationKey: 'line-2',
                DataRefs: [],
                AssetRefs: [],
                LayoutNotes: { '16:9': 'Center' },
            },
        ],
        StateList: [],
        DataBindings: [],
        Audio: {
            Narration: {
                VoiceID: 'voice-eleven-123',
                Provider: 'ElevenLabs',
                Script: [
                    {
                        Key: 'line-1',
                        BeatKey: 'beat-1',
                        Text: 'Revenue reached {kpi.revenue}.',
                    },
                    {
                        Key: 'line-2',
                        BeatKey: 'beat-2',
                        Text: 'Momentum stayed strong.',
                    },
                ],
            },
            Captions: 'Burned',
            Cues: [],
        },
        Render: {
            Renderer: 'HyperFrames',
            RendererVersion: '0.1.8',
            Fps: 30,
            Seed: 7,
            Quality: 'standard',
        },
        Deliverables: {
            Formats: ['16:9'],
            Poster: true,
            ContactSheets: true,
            Source: true,
            Captions: true,
        },
        Interaction: {
            Mode: 'Autonomous',
            MaxRepairRounds: 2,
        },
        Review: {
            Gates: [],
            Rounds: [],
        },
    };
}

describe('RunNarrationPipeline and ResolveNarrationModelID', () => {
    beforeEach(() => {
        vi.clearAllMocks();
        mockAiEngineState.IsInferenceProvider.mockImplementation(
            (mv: { TypeID?: string }) => mv.TypeID === 'type-inference',
        );
        mockAiEngineState.Models = [
            {
                ID: 'model-openai-tts',
                Name: 'OpenAI TTS',
                APIName: 'tts-1',
                IsActive: true,
                AIModelType: 'TTS',
                PowerRank: 100,
                ModelVendors: [
                    { Vendor: 'OpenAI', Status: 'Active', TypeID: 'type-inference' },
                ],
            },
            {
                ID: 'model-eleven-dev-only',
                Name: 'Eleven Labs Developer Row Only',
                APIName: 'eleven-dev-only',
                IsActive: true,
                AIModelType: 'TTS',
                PowerRank: 999,
                ModelVendors: [
                    { Vendor: 'Eleven Labs', Status: 'Active', TypeID: 'type-developer' },
                ],
            },
            {
                ID: 'model-eleven-v3',
                Name: 'Eleven Labs',
                APIName: '',
                IsActive: true,
                AIModelType: 'TTS',
                PowerRank: 5,
                ModelVendors: [
                    { Vendor: 'Eleven Labs', Status: 'Active', TypeID: 'type-inference' },
                ],
            },
            {
                ID: 'model-eleven-v4',
                Name: 'Eleven v4',
                APIName: 'eleven_v4',
                IsActive: true,
                AIModelType: 'TTS',
                PowerRank: 15,
                ModelVendors: [
                    { Vendor: 'Eleven Labs', Status: 'Active', TypeID: 'type-inference' },
                ],
            },
        ];
        mockStorageState.HasStorageAccounts = true;
        mockStorageState.ResolveStorageAccount.mockImplementation((accountId?: string) =>
            mockStorageState.HasStorageAccounts
                ? {
                      account: { ID: accountId ?? 'acc-default', Name: 'Default' },
                      provider: { ID: 'prov-1', Name: 'Local', IsActive: true },
                  }
                : null,
        );
        mockStorageEvaluator.UserCanAccessAccount.mockResolvedValue(true);
        mockWellKnownUserSource.GetSystemUser.mockResolvedValue(fakeUser);
        let uploadCounter = 0;
        mockStorageState.UploadFile.mockImplementation(async () => {
            uploadCounter += 1;
            return { FileID: `file-uploaded-${uploadCounter}` };
        });
    });

    it('matches ElevenLabs to metadata vendor "Eleven Labs", ignores Model Developer rows, and picks highest PowerRank', () => {
        expect(ResolveNarrationModelID('ElevenLabs')).toBe('model-eleven-v4');
        expect(ResolveNarrationModelID('eleven-labs')).toBe('model-eleven-v4');
        expect(ResolveNarrationModelID('UnknownVendor')).toBeUndefined();
    });

    it('breaks PowerRank ties deterministically by preferring non-empty APIName, then Name ascending regardless of input order', () => {
        const legacyWithoutApi = {
            ID: 'model-eleven-legacy',
            Name: 'Eleven Labs',
            APIName: '',
            IsActive: true,
            AIModelType: 'TTS',
            PowerRank: 10,
            ModelVendors: [
                { Vendor: 'Eleven Labs', Status: 'Active', TypeID: 'type-inference' },
            ],
        };
        const v4WithApi = {
            ID: 'model-eleven-v4',
            Name: 'Eleven v4',
            APIName: 'eleven_v4',
            IsActive: true,
            AIModelType: 'TTS',
            PowerRank: 10,
            ModelVendors: [
                { Vendor: 'Eleven Labs', Status: 'Active', TypeID: 'type-inference' },
            ],
        };

        mockAiEngineState.Models = [legacyWithoutApi, v4WithApi];
        expect(ResolveNarrationModelID('ElevenLabs')).toBe('model-eleven-v4');

        mockAiEngineState.Models = [v4WithApi, legacyWithoutApi];
        expect(ResolveNarrationModelID('ElevenLabs')).toBe('model-eleven-v4');
    });

    it('emits one Error issue and never calls AITextToSpeechRunner when no TTS model matches', async () => {
        const spec = makeBaseSpec();
        spec.Audio.Narration!.Provider = 'NonExistentProvider';

        const result = await RunNarrationPipeline(spec, {
            ContextUser: fakeUser,
            BindingText: { 'kpi.revenue': '$14.2M' },
        });

        expect(mockRunTextToSpeech).not.toHaveBeenCalled();
        expect(result.Clips).toEqual([]);
        expect(result.Issues).toEqual([
            expect.objectContaining({
                Code: 'NarrationModelNotFound',
                Severity: 'Error',
            }),
        ]);
    });

    it('skips model resolution when options.ModelID is explicitly supplied', async () => {
        const spec = makeBaseSpec();
        spec.Audio.Narration!.Script = [
            { Key: 'line-1', BeatKey: 'beat-1', Text: 'Direct model pin.' },
        ];
        mockRunTextToSpeech.mockResolvedValueOnce({
            Success: true,
            PromptRunID: 'pr-1',
            SpeechResult: {
                success: true,
                content: '',
                data: Buffer.alloc(16_000),
                Alignment: makeAlignmentForWord('Direct', 0.0, 1.5),
            } satisfies SpeechResult,
        });

        await RunNarrationPipeline(spec, {
            ContextUser: fakeUser,
            ModelID: 'explicit-model-id',
        });

        expect(mockAiEngineState.Config).not.toHaveBeenCalled();
        expect(mockRunTextToSpeech).toHaveBeenCalledTimes(1);
        expect(mockRunTextToSpeech).toHaveBeenCalledWith(
            expect.objectContaining({
                ModelID: 'explicit-model-id',
                IncludeTimestamps: true,
                voice: 'voice-eleven-123',
                output_format: 'mp3_44100_128',
            }),
        );
    });

    it('substitutes {BindingKey} placeholders for TTS and whole-line fallback captions while preserving authored NarrationLine.Text, and rejects Object.prototype keys', async () => {
        const spec = makeBaseSpec();
        spec.Audio.Narration!.Script = [
            {
                Key: 'line-resolved',
                BeatKey: 'beat-1',
                Text: 'Revenue reached {kpi.revenue} this quarter.',
            },
            {
                Key: 'line-unresolved',
                BeatKey: 'beat-2',
                Text: 'Pipeline grew by {kpi.missing}.',
            },
            {
                Key: 'line-proto',
                BeatKey: 'beat-2',
                Text: 'Total {constructor}',
            },
        ];

        // Return no Alignment so BuildWebVtt uses the whole-line fallback caption
        mockRunTextToSpeech.mockResolvedValueOnce({
            Success: true,
            PromptRunID: 'pr-resolved',
            SpeechResult: {
                success: true,
                content: '',
                data: Buffer.alloc(32_000),
            } satisfies SpeechResult,
        });

        const result = await RunNarrationPipeline(spec, {
            ContextUser: fakeUser,
            BindingText: { 'kpi.revenue': '$14.2M' },
        });

        expect(mockRunTextToSpeech).toHaveBeenCalledTimes(1);
        expect(mockRunTextToSpeech).toHaveBeenCalledWith(
            expect.objectContaining({
                text: 'Revenue reached $14.2M this quarter.',
                IncludeTimestamps: true,
                ModelID: 'model-eleven-v4',
                voice: 'voice-eleven-123',
            }),
        );
        expect(result.Spec.Audio.Narration!.Script[0].Text).toBe(
            'Revenue reached {kpi.revenue} this quarter.',
        );
        expect(result.CaptionsVtt).toContain('Revenue reached $14.2M this quarter.');
        expect(result.CaptionsVtt).not.toContain('{kpi.revenue}');
        expect(result.Issues).toContainEqual(
            expect.objectContaining({
                Code: 'UnresolvedPlaceholder',
                Severity: 'Error',
                LineKey: 'line-unresolved',
                BeatKey: 'beat-2',
            }),
        );
        expect(result.Issues).toContainEqual(
            expect.objectContaining({
                Code: 'UnresolvedPlaceholder',
                Severity: 'Error',
                LineKey: 'line-proto',
                BeatKey: 'beat-2',
            }),
        );
    });

    it('applies duration precedence: usage seconds > alignment end > CBR byte estimate', async () => {
        const spec = makeBaseSpec();
        spec.Beats = [
            { ...spec.Beats[0], Key: 'b1', StartSeconds: 0, EndSeconds: 3, NarrationKey: 'l1' },
            { ...spec.Beats[1], Key: 'b2', StartSeconds: 3, EndSeconds: 6, NarrationKey: 'l2' },
            { ...spec.Beats[1], Key: 'b3', StartSeconds: 6, EndSeconds: 9, NarrationKey: 'l3' },
        ];
        spec.Audio.Narration!.Script = [
            { Key: 'l1', BeatKey: 'b1', Text: 'Usage wins.' },
            { Key: 'l2', BeatKey: 'b2', Text: 'Alignment wins.' },
            { Key: 'l3', BeatKey: 'b3', Text: 'CBR estimate wins.' },
        ];

        // Line 1: both usage (3.7s) and alignment (2.1s) present -> usage (3.7s) wins
        mockRunTextToSpeech.mockResolvedValueOnce({
            Success: true,
            PromptRunID: 'pr-1',
            SpeechResult: {
                success: true,
                content: '',
                data: Buffer.alloc(64_000),
                usage: { unitKind: 'Seconds', outputUnits: 3.7 } as SpeechResult['usage'],
                Alignment: makeAlignmentForWord('Usage', 0.0, 2.1),
            } satisfies SpeechResult,
        });

        // Line 2: no usage, alignment ends at 4.4s, 64_000 bytes (4.0s CBR) -> alignment (4.4s) wins
        mockRunTextToSpeech.mockResolvedValueOnce({
            Success: true,
            PromptRunID: 'pr-2',
            SpeechResult: {
                success: true,
                content: '',
                data: Buffer.alloc(64_000),
                Alignment: makeAlignmentForWord('Alignment', 0.0, 4.4),
            } satisfies SpeechResult,
        });

        // Line 3: no usage, no alignment, 32_000 bytes -> 32_000 * 8 / 128_000 = 2.0s CBR estimate + NoWordTimings warning
        mockRunTextToSpeech.mockResolvedValueOnce({
            Success: true,
            PromptRunID: 'pr-3',
            SpeechResult: {
                success: true,
                content: '',
                data: Buffer.alloc(32_000),
            } satisfies SpeechResult,
        });

        const result = await RunNarrationPipeline(spec, {
            ContextUser: fakeUser,
            ModelID: 'model-eleven-v4',
        });

        const fittedLines = result.Spec.Audio.Narration!.Script;
        expect(fittedLines[0].DurationSeconds).toBe(3.7);
        expect(fittedLines[1].DurationSeconds).toBe(4.4);
        expect(fittedLines[2].DurationSeconds).toBe(2.0);
        expect(result.Issues).toContainEqual(
            expect.objectContaining({
                Code: 'NoWordTimings',
                Severity: 'Warning',
                LineKey: 'l3',
            }),
        );
    });

    it('handles storage configured, no storage accounts, and upload failure without throwing', async () => {
        const spec = makeBaseSpec();
        spec.Audio.Narration!.Script = [
            { Key: 'line-1', BeatKey: 'beat-1', Text: 'First clip.' },
            { Key: 'line-2', BeatKey: 'beat-2', Text: 'Second clip.' },
        ];

        mockRunTextToSpeech
            .mockResolvedValueOnce({
                Success: true,
                PromptRunID: 'pr-1',
                SpeechResult: {
                    success: true,
                    content: '',
                    data: Buffer.from('bytes-1'),
                    Alignment: makeAlignmentForWord('First', 0.0, 1.2),
                } satisfies SpeechResult,
            })
            .mockResolvedValueOnce({
                Success: true,
                PromptRunID: 'pr-2',
                SpeechResult: {
                    success: true,
                    content: '',
                    data: Buffer.from('bytes-2'),
                    Alignment: makeAlignmentForWord('Second', 0.0, 1.5),
                } satisfies SpeechResult,
            });

        // First upload succeeds, second upload throws, captions upload succeeds
        mockStorageState.UploadFile
            .mockResolvedValueOnce({ FileID: 'file-clip-1' })
            .mockRejectedValueOnce(new Error('S3 network error'))
            .mockResolvedValueOnce({ FileID: 'file-captions-vtt' });

        const result = await RunNarrationPipeline(spec, {
            ContextUser: fakeUser,
            ModelID: 'model-eleven-v4',
        });

        expect(result.Spec.Audio.Narration!.Script[0].AudioFileID).toBe('file-clip-1');
        expect(result.Spec.Audio.Narration!.Script[1].AudioFileID).toBeUndefined();
        expect(result.Clips).toHaveLength(1);
        expect(result.Clips[0].FileID).toBe('file-clip-1');
        expect(result.CaptionsFileID).toBe('file-captions-vtt');
        expect(result.Issues).toContainEqual(
            expect.objectContaining({
                Code: 'ClipStoreFailed',
                Severity: 'Error',
                LineKey: 'line-2',
                Message: expect.stringContaining('S3 network error'),
            }),
        );

        // Now verify HasStorageAccounts = false
        mockStorageState.HasStorageAccounts = false;
        mockRunTextToSpeech.mockResolvedValue({
            Success: true,
            PromptRunID: 'pr-no-acct',
            SpeechResult: {
                success: true,
                content: '',
                data: Buffer.from('bytes-no-acct'),
                Alignment: makeAlignmentForWord('Clip', 0.0, 1.0),
            } satisfies SpeechResult,
        });

        const noAcctResult = await RunNarrationPipeline(spec, {
            ContextUser: fakeUser,
            ModelID: 'model-eleven-v4',
        });
        expect(noAcctResult.Clips).toHaveLength(2);
        expect(noAcctResult.Clips[0].FileID).toBeUndefined();
        expect(noAcctResult.Issues.filter((i) => i.Code === 'ClipNotStored')).toHaveLength(2);
    });

    it('omits captions when Audio.Captions === "None" and continues after a failed line', async () => {
        const spec = makeBaseSpec();
        spec.Audio.Captions = 'None';
        spec.Audio.Narration!.Script = [
            { Key: 'line-fail', BeatKey: 'beat-1', Text: 'Will fail.' },
            { Key: 'line-ok', BeatKey: 'beat-2', Text: 'Will succeed.' },
        ];

        mockRunTextToSpeech
            .mockResolvedValueOnce({
                Success: false,
                ErrorMessage: 'Rate limit exceeded',
            })
            .mockResolvedValueOnce({
                Success: true,
                PromptRunID: 'pr-ok',
                SpeechResult: {
                    success: true,
                    content: '',
                    data: Buffer.from('ok-bytes'),
                    Alignment: makeAlignmentForWord('Will', 0.0, 2.0),
                } satisfies SpeechResult,
            });

        const result = await RunNarrationPipeline(spec, {
            ContextUser: fakeUser,
            ModelID: 'model-eleven-v4',
        });

        expect(result.CaptionsVtt).toBeUndefined();
        expect(result.CaptionsFileID).toBeUndefined();
        expect(result.Clips).toHaveLength(1);
        expect(result.Clips[0].LineKey).toBe('line-ok');
        expect(result.Issues).toContainEqual(
            expect.objectContaining({
                Code: 'SynthesisFailed',
                Severity: 'Error',
                LineKey: 'line-fail',
                Message: 'Rate limit exceeded',
            }),
        );
    });

    it('forwards runtime APIKeys and CredentialScope to AITextToSpeechRunner.RunTextToSpeech', async () => {
        const spec = makeBaseSpec();
        spec.Audio.Narration!.Script = [
            { Key: 'line-1', BeatKey: 'beat-1', Text: 'Scoped narration test.' },
        ];
        mockRunTextToSpeech.mockResolvedValueOnce({
            Success: true,
            PromptRunID: 'pr-scoped-1',
            SpeechResult: {
                success: true,
                content: '',
                data: Buffer.alloc(16_000),
                Alignment: makeAlignmentForWord('Scoped', 0.0, 1.5),
            } satisfies SpeechResult,
        });

        const runtimeKeys = [{ driverClass: 'ElevenLabsAudioGenerator', apiKey: 'xi-runtime-key' }];
        await RunNarrationPipeline(spec, {
            ContextUser: fakeUser,
            ModelID: 'model-eleven-v4',
            APIKeys: runtimeKeys,
            CredentialScope: 'RuntimeOnly',
        });

        expect(mockRunTextToSpeech).toHaveBeenCalledTimes(1);
        expect(mockRunTextToSpeech).toHaveBeenCalledWith(
            expect.objectContaining({
                APIKeys: runtimeKeys,
                CredentialScope: 'RuntimeOnly',
            }),
        );
    });

    it('sends the pronunciation-normalized text to TTS but keeps display words in WordTimings and captions', async () => {
        const spec = makeBaseSpec();
        spec.Audio.Narration!.Script = [{ Key: 'line-1', BeatKey: 'beat-1', Text: 'Our A.I. runs on MemberJunction today.' }];
        const spoken = 'Our AI runs on Member Junction today.';
        const chars = spoken.split('');
        mockRunTextToSpeech.mockResolvedValueOnce({
            Success: true,
            PromptRunID: 'pr-pron-1',
            SpeechResult: {
                success: true,
                content: '',
                data: Buffer.alloc(16_000),
                Alignment: {
                    Characters: chars,
                    StartSeconds: chars.map((_c, i) => Number((i * 0.05).toFixed(3))),
                    EndSeconds: chars.map((_c, i) => Number(((i + 1) * 0.05).toFixed(3))),
                },
            } satisfies SpeechResult,
        });

        const result = await RunNarrationPipeline(spec, {
            ContextUser: fakeUser,
            ModelID: 'model-eleven-v4',
            PronunciationNotes: 'MemberJunction => Member Junction\nSay Skip with a short i.',
        });

        expect(mockRunTextToSpeech).toHaveBeenCalledWith(expect.objectContaining({ text: spoken }));
        const line = result.Spec.Audio.Narration!.Script[0];
        expect(line.Text).toBe('Our A.I. runs on MemberJunction today.');
        expect(line.SpokenText).toBe(spoken);
        expect(line.WordTimings?.map((w) => w.Word)).toEqual(['Our', 'A.I.', 'runs', 'on', 'MemberJunction', 'today.']);
        const memberJunction = line.WordTimings![4];
        // "Member Junction" spans characters 15..29 of the spoken text (0.05 s per character), shifted by the lead-in.
        expect(memberJunction.EndSeconds - memberJunction.StartSeconds).toBeCloseTo(15 * 0.05, 3);
        expect(result.CaptionsVtt).toContain('A.I.');
        expect(result.CaptionsVtt).toContain('MemberJunction');
        expect(result.CaptionsVtt).not.toContain('Member Junction');
    });

    it('fails pre-flight with StorageUnavailable before invoking paid TTS when RequireDurableStorage is true and no storage account exists (Round 10 M8)', async () => {
        mockStorageState.HasStorageAccounts = false;
        mockStorageState.ResolveStorageAccount.mockReturnValue(null);
        mockWellKnownUserSource.GetSystemUser.mockResolvedValue({ ID: 'sys-1', Name: 'System' });

        const spec = makeBaseSpec();
        const result = await RunNarrationPipeline(spec, {
            ContextUser: fakeUser,
            ModelID: 'model-eleven-v4',
            BindingText: { 'kpi.revenue': '$10M' },
            RequireDurableStorage: true,
        });

        expect(mockRunTextToSpeech).not.toHaveBeenCalled();
        expect(result.Clips).toHaveLength(0);
        expect(result.Issues).toContainEqual(
            expect.objectContaining({
                Code: 'StorageUnavailable',
                Severity: 'Error',
            }),
        );
    });

    it('stops synthesizing before the second narration line when CancellationToken aborts during line 1 (F-4)', async () => {
        const spec = makeBaseSpec();
        const controller = new AbortController();
        mockRunTextToSpeech.mockImplementationOnce(async (params: { CancellationToken?: AbortSignal }) => {
            expect(params.CancellationToken).toBe(controller.signal);
            controller.abort();
            return {
                Success: true,
                PromptRunID: 'pr-cancel-line-1',
                SpeechResult: {
                    success: true,
                    content: '',
                    data: Buffer.alloc(16_000),
                } satisfies SpeechResult,
            };
        });

        const result = await RunNarrationPipeline(spec, {
            ContextUser: fakeUser,
            ModelID: 'model-eleven-v4',
            BindingText: { 'kpi.revenue': '$10M' },
            CancellationToken: controller.signal,
        });

        expect(mockRunTextToSpeech).toHaveBeenCalledTimes(1);
        expect(result.Issues).toContainEqual(
            expect.objectContaining({
                Code: 'Cancelled',
                Severity: 'Error',
            }),
        );
        expect(result.CaptionsFileID).toBeUndefined();
    });

    it('forwards spec Audio.Narration ModelID, VendorID, voice_settings, and instructions and fails closed on unknown ModelID', async () => {
        const elevenModel = mockAiEngineState.Models.find((m) => m['ID'] === 'model-eleven-v4') as {
            ModelVendors: Array<Record<string, unknown>>;
        };
        elevenModel.ModelVendors[0]['VendorID'] = 'vendor-eleven';
        const spec = makeBaseSpec();
        spec.Audio.Narration = {
            ...spec.Audio.Narration!,
            ModelID: 'model-eleven-v4',
            VendorID: 'vendor-eleven',
            Provider: 'ElevenLabs',
            VoiceID: 'voice-rachel',
            Speed: 1.08,
            Stability: 0.55,
            SimilarityBoost: 0.82,
            Style: 0.2,
            UseSpeakerBoost: true,
            Instructions: 'Warm executive tone',
        };

        mockRunTextToSpeech.mockResolvedValue({
            Success: true,
            PromptRunID: 'pr-tts-settings',
            SpeechResult: {
                success: true,
                content: '',
                data: Buffer.alloc(16_000),
            } satisfies SpeechResult,
        });

        const okResult = await RunNarrationPipeline(spec, {
            ContextUser: fakeUser,
            BindingText: { 'kpi.revenue': '$10M' },
        });
        expect(okResult.Issues.filter((i) => i.Severity === 'Error')).toEqual([]);
        expect(mockRunTextToSpeech).toHaveBeenCalledWith(
            expect.objectContaining({
                ModelID: 'model-eleven-v4',
                VendorID: 'vendor-eleven',
                voice: 'voice-rachel',
                instructions: 'Warm executive tone',
                voice_settings: expect.objectContaining({
                    speed: 1.08,
                    stability: 0.55,
                    similarity_boost: 0.82,
                    style: 0.2,
                    use_speaker_boost: true,
                }),
            }),
        );

        // Explicit unknown ModelID must fail closed with NarrationModelNotFound instead of silently falling back
        mockRunTextToSpeech.mockClear();
        const missingModelSpec = makeBaseSpec();
        missingModelSpec.Audio.Narration = {
            ...missingModelSpec.Audio.Narration!,
            ModelID: '00000000-0000-4000-8000-000000000999',
        };
        const missingResult = await RunNarrationPipeline(missingModelSpec, {
            ContextUser: fakeUser,
            BindingText: { 'kpi.revenue': '$10M' },
        });
        expect(mockRunTextToSpeech).not.toHaveBeenCalled();
        expect(missingResult.Issues).toContainEqual(
            expect.objectContaining({
                Code: 'NarrationModelNotFound',
                Severity: 'Error',
            }),
        );
    });
});
