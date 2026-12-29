/**
 * Agent-level regression test for F-7: durable user-scoped narration stem caching across
 * sequential `VideoStudioPreProductionAgent` executions.
 */

import { beforeEach, describe, expect, it, vi } from 'vitest';
import type {
    AgentConfiguration,
    ExecuteAgentParams,
    MJAIAgentRunEntityExtended,
    MJAIAgentRunStepEntityExtended,
} from '@memberjunction/ai-core-plus';
import { SpeechAlignment, SpeechResult } from '@memberjunction/ai';
import { RunView, type UserInfo } from '@memberjunction/core';
import { VideoStudioEngine } from '@memberjunction/core-entities';
import { VIDEO_STUDIO_SPEC_VERSION, type VideoGenerationSpec } from '@memberjunction/video-studio-core';

interface SimulatedFileRow {
    ID: string;
    Name: string;
    Description: string;
    ContentType: string;
    Status: string;
    OwnerUserID: string;
    Bytes: Buffer;
}

const {
    mockRunTextToSpeech,
    mockAiEngineState,
    fileStore,
} = vi.hoisted(() => ({
    mockRunTextToSpeech: vi.fn(),
    mockAiEngineState: {
        Config: vi.fn().mockResolvedValue(undefined),
        Models: [
            {
                ID: 'tts-model-durable',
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
    fileStore: new Map<string, SimulatedFileRow>(),
}));

let nextFileCounter = 1;

vi.mock('@memberjunction/ai-prompts', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/ai-prompts')>();
    return {
        ...actual,
        AIPromptRunner: vi.fn(),
        AITextToSpeechRunner: class {
            public Provider?: unknown;
            public RunTextToSpeech = mockRunTextToSpeech;
        },
    };
});

vi.mock('@memberjunction/ai-engine-base', () => ({
    AIEngineBase: {
        get Instance() {
            return mockAiEngineState;
        },
    },
}));

vi.mock('../storage.js', () => ({
    IsEphemeralFileID: () => false,
    GetEphemeralFileMetadata: () => undefined,
    IsTerminalStorageError: () => false,
    VerifyDurableStorageAvailable: vi.fn().mockResolvedValue({ Available: true, AccountID: 'acc-1' }),
    StoreFile: vi.fn(async (input: {
        Content: Buffer;
        FileName: string;
        MimeType: string;
        Description?: string;
        ContextUser: UserInfo;
    }) => {
        const id = `99999999-9999-4999-8999-${String(nextFileCounter++).padStart(12, '0')}`;
        fileStore.set(id, {
            ID: id,
            Name: input.FileName,
            Description: input.Description ?? '',
            ContentType: input.MimeType,
            Status: 'Uploaded',
            OwnerUserID: input.ContextUser.ID,
            Bytes: Buffer.from(input.Content),
        });
        return id;
    }),
    ReadStoredFileWithType: vi.fn(async (fileId: string, contextUser: UserInfo) => {
        const row = fileStore.get(fileId);
        if (!row || row.OwnerUserID !== contextUser.ID) {
            throw new Error(`Access denied or file not found: ${fileId}`);
        }
        return { Bytes: Buffer.from(row.Bytes), ContentType: row.ContentType };
    }),
    ReadStoredFile: vi.fn(async (fileId: string, contextUser: UserInfo) => {
        const row = fileStore.get(fileId);
        if (!row || row.OwnerUserID !== contextUser.ID) {
            throw new Error(`Access denied or file not found: ${fileId}`);
        }
        return Buffer.from(row.Bytes);
    }),
}));

import { VideoStudioPreProductionAgent } from '../agents/pre-production-agent.js';

function makeSpeechResult(text: string, durationSec: number): SpeechResult {
    const res = new SpeechResult();
    res.success = true;
    res.data = Buffer.from(`MP3:${text}`);
    res.usage = { unitKind: 'Seconds', inputUnits: 0, outputUnits: durationSec } as SpeechResult['usage'];
    const chars = text.split('');
    const step = chars.length > 0 ? durationSec / chars.length : 0.1;
    const align: SpeechAlignment = {
        Characters: chars,
        StartSeconds: chars.map((_c, i) => Number((i * step).toFixed(3))),
        EndSeconds: chars.map((_c, i) => Number(((i + 1) * step).toFixed(3))),
    };
    res.Alignment = align;
    return res;
}

function makeNarratedSpec(line1Text: string, line2Text: string): VideoGenerationSpec {
    return {
        SpecVersion: VIDEO_STUDIO_SPEC_VERSION,
        Status: 'Approved',
        Archetype: { Name: 'Briefing' },
        Film: {
            OneSentence: 'Quarterly growth briefing',
            Audience: 'Leadership',
            Purpose: 'Review revenue milestones',
            DurationSeconds: 8,
            Formats: ['16:9'],
        },
        Assets: { Approved: [], Required: [], NeverInvent: [] },
        Style: {
            Palette: [{ Name: 'bg', Value: '#FFFFFF', Usage: 'Background' }],
            Typography: [{ Role: 'Headline', FontFamily: 'Inter', Weight: 700, SizeByFormat: { '16:9': '64px' } }],
            Composition: 'Clean layout',
            Pacing: { AvgSecondsBetweenChanges: 4, HoldRules: 'Hold 2s' },
            MotionRules: [],
            Keep: [],
            Avoid: [],
            References: [],
        },
        Beats: [
            {
                Key: 'beat-1',
                Label: 'Opening',
                StartSeconds: 0,
                EndSeconds: 4,
                EntryState: 'start',
                ExitState: 'open',
                Purpose: 'Introduce quarter',
                OnScreenText: ['Q4 Results'],
                DataRefs: [],
                AssetRefs: [],
                LayoutNotes: { '16:9': 'Centered' },
            },
            {
                Key: 'beat-2',
                Label: 'Closing',
                StartSeconds: 4,
                EndSeconds: 8,
                EntryState: 'open',
                ExitState: 'close',
                Purpose: 'Summarize',
                OnScreenText: ['Outlook'],
                DataRefs: [],
                AssetRefs: [],
                LayoutNotes: { '16:9': 'Centered' },
            },
        ],
        DataBindings: [],
        Audio: {
            Narration: {
                Enabled: true,
                Provider: 'ElevenLabs',
                VoiceID: 'voice-rachel',
                Script: [
                    { Key: 'line-1', BeatKey: 'beat-1', Text: line1Text },
                    { Key: 'line-2', BeatKey: 'beat-2', Text: line2Text },
                ],
            },
            Cues: [],
            Captions: 'Sidecar',
        },
        Render: { Renderer: 'HyperFrames', RendererVersion: '0.8.134', Fps: 30, Seed: 1, Quality: 'draft' },
        Interaction: { Mode: 'Autonomous', MaxRepairRounds: 1 },
        Deliverables: { Formats: ['16:9'], Poster: false, ContactSheets: false, Source: false, Captions: true },
        Review: { Gates: [], Rounds: [] },
    };
}

async function runPreProductionAgent(spec: VideoGenerationSpec, user: UserInfo, runId: string) {
    const agent = new VideoStudioPreProductionAgent();
    const internal = agent as unknown as {
        _agentRun: MJAIAgentRunEntityExtended;
        createStepEntity: (opts: { stepType: string; stepName: string }) => Promise<MJAIAgentRunStepEntityExtended>;
        finalizeStepEntity: () => Promise<void>;
        executeAgentInternal: (
            params: ExecuteAgentParams<VideoGenerationSpec>,
            config: AgentConfiguration,
        ) => Promise<{ finalStep: { step: string; newPayload: VideoGenerationSpec; message?: string }; stepCount: number }>;
    };
    internal._agentRun = { ID: runId, Steps: [] } as unknown as MJAIAgentRunEntityExtended;
    internal.createStepEntity = vi.fn(async (opts) => ({
        ID: `step-${opts.stepName}`,
        StepType: opts.stepType,
        StepName: opts.stepName,
    } as unknown as MJAIAgentRunStepEntityExtended));
    internal.finalizeStepEntity = vi.fn(async () => undefined);

    return internal.executeAgentInternal(
        {
            agent: {} as never,
            conversationMessages: [],
            contextUser: user,
            payload: spec,
        },
        {} as AgentConfiguration,
    );
}

describe('VideoStudioPreProductionAgent durable user-scoped narration stem cache (F-7)', () => {
    const userA = { ID: '11111111-1111-4111-8111-111111111111', Name: 'Producer A' } as UserInfo;
    const userB = { ID: '22222222-2222-4222-8222-222222222222', Name: 'Producer B' } as UserInfo;

    beforeEach(() => {
        fileStore.clear();
        nextFileCounter = 1;
        mockRunTextToSpeech.mockReset();
        vi.restoreAllMocks();

        vi.spyOn(VideoStudioEngine.Instance, 'Config').mockResolvedValue(undefined);
        vi.spyOn(VideoStudioEngine.Instance, 'GetArchetypeByName').mockReturnValue(undefined);
        // Simulate MJ: Files RLS: each caller only sees Uploaded files they are authorized to read.
        vi.spyOn(RunView.prototype, 'RunView').mockImplementation(async (params, contextUser) => {
            if (params.EntityName === 'MJ: Files') {
                const filter = typeof params.ExtraFilter === 'string' ? params.ExtraFilter : '';
                const nameMatch = /Name\s*=\s*'([^']+)'/.exec(filter);
                const targetName = nameMatch?.[1];
                const callerId = contextUser?.ID;
                const matching = Array.from(fileStore.values())
                    .filter((row) => row.Status === 'Uploaded' && row.OwnerUserID === callerId && (!targetName || row.Name === targetName))
                    .map((row) => ({
                        ID: row.ID,
                        Name: row.Name,
                        Description: row.Description,
                        ContentType: row.ContentType,
                        Status: row.Status,
                    }));
                return { Success: true, Results: matching } as never;
            }
            return { Success: true, Results: [] } as never;
        });

        mockRunTextToSpeech.mockImplementation(async (params: { text: string }) => ({
            Success: true,
            PromptRunID: `pr-${params.text.length}`,
            SpeechResult: makeSpeechResult(params.text, 2.2),
        }));
    });

    it('reuses unchanged stems across separate Pre-Production runs so editing 1 line makes exactly 1 TTS call, while isolating cross-user files', async () => {
        // Run 1: fresh agent, 2 lines => 2 TTS calls
        const run1 = await runPreProductionAgent(
            makeNarratedSpec('Revenue grew forty percent.', 'Draft closing remark.'),
            userA,
            'aaaa1111-1111-4111-8111-111111111111',
        );
        expect(run1.finalStep.step, run1.finalStep.message).toBe('Success');
        expect(mockRunTextToSpeech).toHaveBeenCalledTimes(2);
        const line1FileIdFromRun1 = run1.finalStep.newPayload.Audio.Narration!.Script[0].AudioFileID;
        const line1WordTimingsFromRun1 = run1.finalStep.newPayload.Audio.Narration!.Script[0].WordTimings;
        expect(line1FileIdFromRun1).toBeDefined();
        expect(line1WordTimingsFromRun1?.length).toBeGreaterThan(0);

        // Run 2: brand-new agent instance (empty memory cache!), edit ONLY line 2 => EXACTLY 1 TTS call!
        mockRunTextToSpeech.mockClear();
        const run2 = await runPreProductionAgent(
            makeNarratedSpec('Revenue grew forty percent.', 'Final approved closing remark.'),
            userA,
            'aaaa2222-2222-4222-8222-222222222222',
        );
        expect(run2.finalStep.step, run2.finalStep.message).toBe('Success');
        expect(mockRunTextToSpeech).toHaveBeenCalledTimes(1);
        expect(mockRunTextToSpeech.mock.calls[0][0].text).toBe('Final approved closing remark.');
        // Line 1 durably reused its stored MJ: Files ID and word timings from Run 1
        expect(run2.finalStep.newPayload.Audio.Narration!.Script[0].AudioFileID).toBe(line1FileIdFromRun1);
        expect(run2.finalStep.newPayload.Audio.Narration!.Script[0].WordTimings?.map((w) => w.Word)).toEqual(
            line1WordTimingsFromRun1?.map((w) => w.Word),
        );

        // Run 3: different user with identical lines cannot read userA's files => 2 fresh TTS calls (RLS isolation)
        mockRunTextToSpeech.mockClear();
        const run3 = await runPreProductionAgent(
            makeNarratedSpec('Revenue grew forty percent.', 'Final approved closing remark.'),
            userB,
            'bbbb3333-3333-4333-8333-333333333333',
        );
        expect(run3.finalStep.step, run3.finalStep.message).toBe('Success');
        expect(mockRunTextToSpeech).toHaveBeenCalledTimes(2);
        expect(run3.finalStep.newPayload.Audio.Narration!.Script[0].AudioFileID).not.toBe(line1FileIdFromRun1);
    });
});
