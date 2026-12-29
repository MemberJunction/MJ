import { describe, expect, it, vi } from 'vitest';
import { SpeechAlignment, SpeechResult } from '@memberjunction/ai';
import type { UserInfo } from '@memberjunction/core';
import {
    CompileSceneSequence,
    MJ_BEAT_SLOTS_SCRIPT_PATH,
    VIDEO_STUDIO_SPEC_VERSION,
    type VideoGenerationSpec,
} from '@memberjunction/video-studio-core';

const { mockRunTextToSpeech, mockAiEngineState, mockStorageState, mockStorageEvaluator, mockWellKnownUserSource } = vi.hoisted(() => ({
    mockRunTextToSpeech: vi.fn(),
    mockAiEngineState: {
        Config: vi.fn().mockResolvedValue(undefined),
        Models: [
            {
                ID: 'tts-model-1',
                Name: 'ElevenLabs Multilingual',
                APIName: 'eleven_multilingual',
                IsActive: true,
                AIModelType: 'TTS',
                PowerRank: 100,
                ModelVendors: [{ Status: 'Active', TypeID: 'type-inference', Vendor: 'ElevenLabs' }],
            },
        ],
        IsInferenceProvider: vi.fn((mv: { TypeID?: string }) => mv.TypeID === 'type-inference'),
    },
    mockStorageState: {
        Config: vi.fn().mockResolvedValue(undefined),
        HasStorageAccounts: true,
        ResolveStorageAccount: vi.fn(() => ({
            account: { ID: 'acc-1', Name: 'Default' },
            provider: { ID: 'prov-1', Name: 'Local', IsActive: true },
        })),
        RefreshAfterMiss: vi.fn().mockResolvedValue(undefined),
        UploadFile: vi.fn(async () => ({ FileID: '11111111-1111-4111-8111-111111111111', StoragePath: 'audio/clip.mp3' })),
    },
    mockStorageEvaluator: {
        UserCanAccessAccount: vi.fn().mockResolvedValue(true),
    },
    mockWellKnownUserSource: {
        GetSystemUser: vi.fn().mockResolvedValue({ ID: 'sys-user', Name: 'System' }),
        IsSystemUser: vi.fn(() => false),
    },
}));

vi.mock('@memberjunction/ai-agents', () => ({
    ActiveAgentRunTreeRegistry: { Instance: { Find: () => undefined } },
    BaseAgent: class {},
    BaseAgentType: class {},
    LoopAgentType: class {},
}));

vi.mock('@memberjunction/agent-harness', () => ({
    HarnessAgentType: class {},
    BaseAgentHarness: class {},
}));

vi.mock('@memberjunction/ai-prompts', () => ({
    AITextToSpeechRunner: class {
        public Provider?: unknown;
        public RunTextToSpeech = mockRunTextToSpeech;
    },
}));

vi.mock('@memberjunction/ai-engine-base', () => ({
    AIEngineBase: {
        get Instance() {
            return mockAiEngineState;
        },
    },
}));

vi.mock('../storage.js', () => ({
    StoreFile: vi.fn(async () => '11111111-1111-4111-8111-111111111111'),
    ReadStoredFile: vi.fn(async () => Buffer.from('FAKE')),
    ReadStoredFileWithType: vi.fn(async () => ({ Bytes: Buffer.from('FAKE'), ContentType: 'audio/mpeg' })),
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
        WellKnownUserSource: {
            get Instance() {
                return mockWellKnownUserSource;
            },
        },
    };
});

import { ApplySlottedBeatEditsWithoutLlm } from '../agents/motion-engineer-agent.js';
import { ClearStaleEvidence } from '../gates.js';
import {
    ComputeNarrationStemDigest,
    InMemoryNarrationStemCache,
    RunNarrationPipeline,
} from '../narration/narration-pipeline.js';
import { BuildRenderBundle } from '../render/bundle.js';
import { CreateDeliveredSpecFixture } from './fixtures/delivered-spec.fixture.js';

describe('Video Studio slotted zero-LLM re-render, gate preservation, and speech stem caching', () => {
    const user = { ID: 'user-1', Name: 'Producer' } as UserInfo;

    it('ApplySlottedBeatEditsWithoutLlm updates touched beat with 0 LLM calls and preserves untouched beat modules + G2', () => {
        const seq = CompileSceneSequence([
            { Kind: 'Title', BeatKey: 'beat-1', StartSeconds: 0, EndSeconds: 5, Headline: 'Old Title' },
            {
                Kind: 'KpiChart',
                BeatKey: 'beat-2',
                StartSeconds: 5,
                EndSeconds: 10,
                Title: 'KPI Overview',
                KpiLabel: 'ARR',
                KpiValue: '$10M',
            },
        ]);
        const spec = CreateDeliveredSpecFixture();
        spec.Beats = spec.Beats.slice(0, 2);
        spec.Beats[0].Key = 'beat-1';
        spec.Beats[1].Key = 'beat-2';
        spec.Output!.Source = {
            '16:9': { Format: '16:9', EntryFile: 'index.html', Files: { ...seq.Files }, AssetKeys: [] },
        };
        spec.MediaExtensions = { SlottedModulesById: seq.SlottedModulesById };

        const untouchedBeat1Before = spec.Output!.Source!['16:9']!.Files['beats/beat-1.js'];
        const outcome = ApplySlottedBeatEditsWithoutLlm(spec, [
            { BeatKey: 'beat-2', SlotValues: { kpiValue: '$12.4M' } },
        ]);

        expect(outcome.LlmCalls).toBe(0);
        expect(outcome.EditResult.Valid).toBe(true);
        expect(outcome.Spec.Output!.Source!['16:9']!.Files['beats/beat-1.js']).toBe(untouchedBeat1Before);
        expect(outcome.Spec.Output!.Source!['16:9']!.Files['beats/beat-2.js']).toContain('$12.4M');
        expect(outcome.Spec.Output!.Source!['16:9']!.Files[MJ_BEAT_SLOTS_SCRIPT_PATH]).toContain('$12.4M');
        // Render evidence cleared while G2 approval & Output.Source survive
        expect(outcome.Spec.Output?.Videos).toBeUndefined();
        expect(outcome.Spec.Review.Gates.some((g) => g.Gate === 'G2')).toBe(true);
        expect(outcome.Spec.Review.Gates.some((g) => g.Gate === 'G3' || g.Gate === 'G4')).toBe(false);
    });

    it('ClearStaleEvidence with ChangedBeatKeys preserves untouched beat modules in Output.Source', () => {
        const seq = CompileSceneSequence([
            { Kind: 'Title', BeatKey: 'beat-1', StartSeconds: 0, EndSeconds: 5, Headline: 'Keep Me' },
            { Kind: 'Statement', BeatKey: 'beat-2', StartSeconds: 5, EndSeconds: 10, Statement: 'Edit Me' },
        ]);
        const spec = CreateDeliveredSpecFixture();
        spec.Output!.Source = {
            '16:9': { Format: '16:9', EntryFile: 'index.html', Files: { ...seq.Files }, AssetKeys: [] },
        };
        spec.MediaExtensions = { SlottedModulesById: seq.SlottedModulesById };

        ClearStaleEvidence('Storyboard', spec, { ChangedBeatKeys: ['beat-2'] });

        expect(spec.Output?.Source?.['16:9']?.Files['beats/beat-1.js']).toBeDefined();
        expect(spec.Output?.Source?.['16:9']?.Files['beats/beat-2.js']).toBeUndefined();
        expect(spec.Output?.Videos).toBeUndefined();
    });

    it('BuildRenderBundle injects mj/beat-slots.js for slotted specs', async () => {
        const seq = CompileSceneSequence([
            { Kind: 'Title', BeatKey: 'beat-1', StartSeconds: 0, EndSeconds: 5, Headline: 'Slotted Hero' },
        ]);
        const spec = CreateDeliveredSpecFixture();
        spec.Assets.Approved = [];
        spec.Audio.Narration = undefined;
        spec.DataBindings = [];
        spec.Output!.Source = {
            '16:9': {
                Format: '16:9',
                EntryFile: 'index.html',
                Files: { 'index.html': '<!doctype html><html><head></head><body></body></html>' },
                AssetKeys: [],
            },
        };
        spec.MediaExtensions = { SlottedModulesById: seq.SlottedModulesById };

        const bundle = await BuildRenderBundle(spec, '16:9', { ContextUser: user });
        const slotScript = bundle.Files.find((f) => f.Path === MJ_BEAT_SLOTS_SCRIPT_PATH);
        expect(slotScript?.Content).toContain('Slotted Hero');
        expect(bundle.Files.find((f) => f.Path === 'index.html')?.Content).toContain(MJ_BEAT_SLOTS_SCRIPT_PATH);
    });

    it('ComputeNarrationStemDigest distinguishes text, voiceId, pronunciation, and speed', () => {
        const base = ComputeNarrationStemDigest({
            Text: 'Revenue grew 42 percent.',
            VoiceID: 'voice-rachel',
            Pronunciation: 'ARR => A R R',
            Speed: 1.0,
        });
        expect(base).toMatch(/^[0-9a-f]{64}$/);
        expect(
            ComputeNarrationStemDigest({
                Text: 'Revenue grew 42 percent.',
                VoiceID: 'voice-rachel',
                Pronunciation: 'ARR => A R R',
                Speed: 1.0,
            }),
        ).toBe(base);
        expect(
            ComputeNarrationStemDigest({
                Text: 'Revenue grew 45 percent.',
                VoiceID: 'voice-rachel',
                Pronunciation: 'ARR => A R R',
                Speed: 1.0,
            }),
        ).not.toBe(base);
        expect(
            ComputeNarrationStemDigest({
                Text: 'Revenue grew 42 percent.',
                VoiceID: 'voice-adam',
                Pronunciation: 'ARR => A R R',
                Speed: 1.0,
            }),
        ).not.toBe(base);
        expect(
            ComputeNarrationStemDigest({
                Text: 'Revenue grew 42 percent.',
                VoiceID: 'voice-rachel',
                Pronunciation: 'ARR => Annual Recurring Revenue',
                Speed: 1.0,
            }),
        ).not.toBe(base);
        expect(
            ComputeNarrationStemDigest({
                Text: 'Revenue grew 42 percent.',
                VoiceID: 'voice-rachel',
                Pronunciation: 'ARR => A R R',
                Speed: 1.15,
            }),
        ).not.toBe(base);
    });

    it('RunNarrationPipeline reuses cached stems by content digest so unchanged lines incur 0 redundant TTS calls', async () => {
        mockRunTextToSpeech.mockReset();
        const makeSpeechResult = (durationSec: number): SpeechResult => {
            const res = new SpeechResult();
            res.success = true;
            res.data = Buffer.from('FAKE-MP3-STEM-BYTES');
            res.usage = { unitKind: 'Seconds', inputUnits: 0, outputUnits: durationSec } as SpeechResult['usage'];
            const align: SpeechAlignment = {
                Characters: ['H', 'i'],
                StartSeconds: [0, 0.2],
                EndSeconds: [0.2, durationSec],
            };
            res.Alignment = align;
            return res;
        };

        mockRunTextToSpeech.mockResolvedValue({
            Success: true,
            SpeechResult: makeSpeechResult(2.0),
            PromptRunID: 'pr-tts-1',
        });

        const baseSpec: VideoGenerationSpec = {
            SpecVersion: VIDEO_STUDIO_SPEC_VERSION,
            Status: 'Approved',
            Archetype: { Name: 'Briefing' },
            Film: { OneSentence: 'Test', Audience: 'Exec', Purpose: 'Inform', DurationSeconds: 6, Formats: ['16:9'] },
            Assets: { Approved: [], Required: [], NeverInvent: [] },
            Style: {
                Palette: [],
                Typography: [],
                Composition: 'Clean',
                Pacing: { AvgSecondsBetweenChanges: 3, HoldRules: 'Hold' },
                MotionRules: [],
                Keep: [],
                Avoid: [],
                References: [],
            },
            Beats: [
                {
                    Key: 'b1',
                    Label: 'Open',
                    StartSeconds: 0,
                    EndSeconds: 3,
                    EntryState: 'a',
                    ExitState: 'b',
                    Purpose: 'p',
                    OnScreenText: [],
                    DataRefs: [],
                    AssetRefs: [],
                    LayoutNotes: { '16:9': 'clean' },
                },
                {
                    Key: 'b2',
                    Label: 'Close',
                    StartSeconds: 3,
                    EndSeconds: 6,
                    EntryState: 'b',
                    ExitState: 'c',
                    Purpose: 'p',
                    OnScreenText: [],
                    DataRefs: [],
                    AssetRefs: [],
                    LayoutNotes: { '16:9': 'clean' },
                },
            ],
            DataBindings: [],
            Audio: {
                Narration: {
                    Provider: 'ElevenLabs',
                    VoiceID: 'voice-1',
                    Script: [
                        { Key: 'l1', BeatKey: 'b1', Text: 'Unchanged opening line.' },
                        { Key: 'l2', BeatKey: 'b2', Text: 'Second line to edit later.' },
                    ],
                },
                Cues: [],
                Captions: 'None',
            },
            Render: { Renderer: 'HyperFrames', RendererVersion: '0.8.134', Fps: 30, Seed: 1, Quality: 'draft' },
            Interaction: { Mode: 'Autonomous', MaxRepairRounds: 0 },
            Deliverables: { Formats: ['16:9'], Poster: false, ContactSheets: false, Source: false, Captions: false },
            Review: { Gates: [], Rounds: [] },
        };

        const stemCache = new InMemoryNarrationStemCache();

        // First run: 2 misses → 2 TTS calls
        const run1 = await RunNarrationPipeline(baseSpec, {
            ContextUser: user,
            ArtifactID: '22222222-2222-4222-8222-222222222222',
            StemCache: stemCache,
            Speed: 1.0,
        });
        expect(mockRunTextToSpeech).toHaveBeenCalledTimes(2);
        expect(run1.CacheHits).toBe(0);
        expect(run1.SynthesizedCount).toBe(2);
        expect(stemCache.Size).toBe(2);

        // Second run with IDENTICAL script: 2 cache hits → 0 additional TTS calls!
        const run2 = await RunNarrationPipeline(baseSpec, {
            ContextUser: user,
            ArtifactID: '22222222-2222-4222-8222-222222222222',
            StemCache: stemCache,
            Speed: 1.0,
        });
        expect(mockRunTextToSpeech).toHaveBeenCalledTimes(2);
        expect(run2.CacheHits).toBe(2);
        expect(run2.SynthesizedCount).toBe(0);
        expect(run2.Clips.every((c) => c.CacheHit === true)).toBe(true);

        // Third run editing ONLY line 2: line 1 hits cache, only line 2 invokes TTS (total = 3)!
        const editedSpec = structuredClone(baseSpec);
        editedSpec.Audio.Narration!.Script[1].Text = 'Updated second line only.';
        const run3 = await RunNarrationPipeline(editedSpec, {
            ContextUser: user,
            ArtifactID: '22222222-2222-4222-8222-222222222222',
            StemCache: stemCache,
            Speed: 1.0,
        });
        expect(mockRunTextToSpeech).toHaveBeenCalledTimes(3);
        expect(run3.CacheHits).toBe(1);
        expect(run3.SynthesizedCount).toBe(1);
        expect(run3.Clips[0].CacheHit).toBe(true);
        expect(run3.Clips[1].CacheHit).toBe(false);

        // Fourth run changing Speed => forwards voice_settings.speed to RunTextToSpeech and triggers new synthesis (F-10)
        const run4 = await RunNarrationPipeline(editedSpec, {
            ContextUser: user,
            ArtifactID: '22222222-2222-4222-8222-222222222222',
            StemCache: stemCache,
            Speed: 1.25,
        });
        expect(mockRunTextToSpeech).toHaveBeenCalledTimes(5);
        expect(run4.CacheHits).toBe(0);
        expect(run4.SynthesizedCount).toBe(2);
        expect(mockRunTextToSpeech.mock.calls[3][0]).toMatchObject({
            voice_settings: { speed: 1.25 },
        });
        expect(mockRunTextToSpeech.mock.calls[4][0]).toMatchObject({
            voice_settings: { speed: 1.25 },
        });
    });
});
