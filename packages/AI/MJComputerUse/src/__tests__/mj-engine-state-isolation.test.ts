import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
    BaseBrowserAdapter,
    BrowserAction,
    ActionExecutionResult,
    CookieEntry,
    ComputerUseTrace,
    TraceStep,
    AppProfile,
    SettleConfig,
} from '@memberjunction/computer-use';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import { AIEngine } from '@memberjunction/aiengine';
import type { MJAIPromptEntityExtended } from '@memberjunction/ai-core-plus';
import { MJComputerUseEngine } from '../engine/MJComputerUseEngine.js';
import { MJRunComputerUseParams } from '../types/mj-params.js';

class MinimalAdapter extends BaseBrowserAdapter {
    public Url = 'http://localhost:4200/app';
    public async Launch(): Promise<void> {}
    public async Close(): Promise<void> {}
    public async Navigate(url: string): Promise<void> {
        this.Url = url;
    }
    public async CaptureScreenshot(): Promise<string> {
        return 'FAKE_SCREENSHOT';
    }
    public async ExecuteAction(action: BrowserAction): Promise<ActionExecutionResult> {
        const r = new ActionExecutionResult(action);
        r.Success = true;
        return r;
    }
    public async SetExtraHeaders(): Promise<void> {}
    public async SetCookies(_c: CookieEntry[]): Promise<void> {}
    public async SetLocalStorage(): Promise<void> {}
    public get CurrentUrl(): string {
        return this.Url;
    }
    public get IsOpen(): boolean {
        return true;
    }
    public get ViewportWidth(): number {
        return 1280;
    }
    public get ViewportHeight(): number {
        return 720;
    }
}

function fastParams(overrides: Partial<MJRunComputerUseParams> = {}): MJRunComputerUseParams {
    const p = new MJRunComputerUseParams();
    p.Goal = 'test goal';
    p.StartUrl = 'http://localhost:4200/app';
    p.MaxSteps = 2;
    p.ContextUser = { ID: 'user-1', Name: 'Test User' } as UserInfo;
    const profile = new AppProfile();
    const settle = new SettleConfig();
    settle.MaxWaitMs = 10;
    settle.PollMs = 5;
    settle.NetworkIdleCapMs = 5;
    settle.MinWaitMs = 0;
    profile.Settle = settle;
    p.AppProfile = profile;
    Object.assign(p, overrides);
    return p;
}

const fakeControllerPrompt = { ID: 'prompt-ctrl', Name: 'Computer Use - Controller', Status: 'Active' } as unknown as MJAIPromptEntityExtended;
const fakeJudgePrompt = { ID: 'prompt-judge', Name: 'Computer Use - Judge', Status: 'Active' } as unknown as MJAIPromptEntityExtended;
const fakeHealPrompt = { ID: 'prompt-heal', Name: 'Computer Use - Heal', Status: 'Active' } as unknown as MJAIPromptEntityExtended;

describe('MJComputerUseEngine media correlation and Replay state isolation', () => {
    beforeEach(() => {
        vi.restoreAllMocks();
        vi.spyOn(AIEngine.Instance, 'Config').mockResolvedValue(undefined as never);
        vi.spyOn(AIEngine.Instance, 'Prompts', 'get').mockReturnValue([
            fakeControllerPrompt,
            fakeJudgePrompt,
            fakeHealPrompt,
        ]);
        vi.spyOn(AIEngine.Instance, 'GetModalityByName').mockReturnValue({ ID: 'modality-image' } as never);
    });

    it('captures promptRunId synchronously for persistStepMedia and awaits pending saves before Run() resolves', async () => {
        const engine = new MJComputerUseEngine();
        engine.SetBrowserAdapter(new MinimalAdapter());

        const savedMedias: Array<{ stepNumber: number; promptRunId: string }> = [];
        let releaseStep1MediaEntity!: () => void;
        let entityCall = 0;

        const provider = {
            GetEntityObject: vi.fn(async () => {
                entityCall++;
                const thisCall = entityCall;
                if (thisCall === 1) {
                    // Hold step 1's GetEntityObject until step 2 has executed and updated lastPromptRunId.
                    await new Promise<void>((resolve) => {
                        releaseStep1MediaEntity = resolve;
                    });
                }
                const entity = {
                    PromptRunID: '',
                    ModalityID: '',
                    MimeType: '',
                    InlineData: '',
                    DisplayOrder: 0,
                    Width: null as number | null,
                    Height: null as number | null,
                    DurationSeconds: 0,
                    FileName: '',
                    Description: '',
                    Save: vi.fn(async () => {
                        savedMedias.push({ stepNumber: entity.DisplayOrder, promptRunId: entity.PromptRunID });
                        return true;
                    }),
                };
                return entity;
            }),
        } as unknown as IMetadataProvider;
        engine.Provider = provider;

        let ctrlCall = 0;
        const promptRunner = (engine as unknown as { promptRunner: { ExecutePrompt: ReturnType<typeof vi.fn> } }).promptRunner;
        promptRunner.ExecutePrompt = vi.fn(async (promptParams: { prompt: { ID: string } }) => {
            if (promptParams.prompt.ID === fakeControllerPrompt.ID) {
                ctrlCall++;
                if (ctrlCall === 2) {
                    // Release step 1's suspended GetEntityObject AFTER step 2's controller prompt returns
                    // (step 2 sets lastPromptRunId = 'ctrl-run-2').
                    setTimeout(() => releaseStep1MediaEntity(), 10);
                }
                return {
                    success: true,
                    promptRun: { ID: `ctrl-run-${ctrlCall}` },
                    rawResult: JSON.stringify({
                        reasoning: `step ${ctrlCall}`,
                        actions: [{ type: 'Wait', durationMs: 1 }],
                    }),
                };
            }
            return {
                success: true,
                promptRun: { ID: `judge-run-${ctrlCall}` },
                rawResult: JSON.stringify({ done: false, confidence: 0.5, reason: 'continue' }),
            };
        });

        const params = fastParams({ MaxSteps: 2, PersistStepMedia: true });
        const result = await engine.Run(params);

        expect(result.Steps).toHaveLength(2);
        expect(savedMedias).toHaveLength(2);
        const step1Media = savedMedias.find((m) => m.stepNumber === 1);
        const step2Media = savedMedias.find((m) => m.stepNumber === 2);
        expect(step1Media?.promptRunId).toBe('ctrl-run-1');
        expect(step2Media?.promptRunId).toBe('ctrl-run-2');
    });

    it('clears lastPromptRunId at executeControllerPrompt entry so a failed step does not inherit the prior step PromptRunID', async () => {
        const engine = new MJComputerUseEngine();
        engine.SetBrowserAdapter(new MinimalAdapter());

        let ctrlCall = 0;
        const promptRunner = (engine as unknown as { promptRunner: { ExecutePrompt: ReturnType<typeof vi.fn> } }).promptRunner;
        promptRunner.ExecutePrompt = vi.fn(async (promptParams: { prompt: { ID: string } }) => {
            if (promptParams.prompt.ID === fakeControllerPrompt.ID) {
                ctrlCall++;
                if (ctrlCall === 1) {
                    return {
                        success: true,
                        promptRun: { ID: 'ctrl-run-1' },
                        rawResult: JSON.stringify({
                            reasoning: 'step 1',
                            actions: [{ type: 'Wait', durationMs: 1 }],
                        }),
                    };
                }
                return {
                    success: false,
                    errorMessage: 'transient failure',
                };
            }
            return {
                success: true,
                promptRun: { ID: 'judge-run-1' },
                rawResult: JSON.stringify({ done: false, confidence: 0.5, reason: 'not done' }),
            };
        });

        const params = fastParams({ MaxSteps: 2, PersistStepMedia: false });
        const result = await engine.Run(params);

        expect(result.Steps).toHaveLength(2);
        expect(result.Steps[0].ControllerPromptRunId).toBe('ctrl-run-1');
        expect(result.Steps[1].ControllerPromptRunId).toBeUndefined();
    });

    it('Replay() enforces PrivateMode OmitResultAndMessagesInRunLog=true and isolates stepTracker/lastPromptRunId from prior Run()', async () => {
        const engine = new MJComputerUseEngine();
        engine.SetBrowserAdapter(new MinimalAdapter());

        const capturedPromptParams: Array<{ promptId: string; omitRunLog?: boolean }> = [];
        const promptRunner = (engine as unknown as { promptRunner: { ExecutePrompt: ReturnType<typeof vi.fn> } }).promptRunner;
        promptRunner.ExecutePrompt = vi.fn(async (promptParams: { prompt: { ID: string }; OmitResultAndMessagesInRunLog?: boolean }) => {
            capturedPromptParams.push({
                promptId: promptParams.prompt.ID,
                omitRunLog: promptParams.OmitResultAndMessagesInRunLog,
            });
            if (promptParams.prompt.ID === fakeControllerPrompt.ID) {
                return {
                    success: true,
                    promptRun: { ID: 'run1-ctrl-id' },
                    rawResult: JSON.stringify({
                        reasoning: 'done',
                        actions: [],
                        requestJudgement: true,
                    }),
                };
            }
            return {
                success: true,
                promptRun: { ID: 'judge-id' },
                rawResult: JSON.stringify({ done: true, confidence: 0.95, reason: 'verified' }),
            };
        });

        // 1. Execute Run() with a tracked stepTracker and PrivateMode=false
        const run1StepSaves: string[] = [];
        const provider = {
            GetEntityObject: vi.fn(async () => ({
                NewRecord: vi.fn(),
                AgentRunID: '',
                ParentID: '',
                StepNumber: 0,
                StepType: '',
                StepName: '',
                Status: '',
                StartedAt: new Date(),
                CompletedAt: null as Date | null,
                Success: false,
                TargetLogID: '',
                ErrorMessage: '',
                LatestResult: { CompleteMessage: '' },
                Save: vi.fn(async () => {
                    run1StepSaves.push('saved');
                    return true;
                }),
            })),
        } as unknown as IMetadataProvider;
        engine.Provider = provider;

        const run1Params = fastParams({
            MaxSteps: 1,
            PersistStepMedia: false,
            PrivateMode: false,
            AgentRunId: 'agent-run-1',
            AgentRunStepID: 'parent-step-1',
        });
        await engine.Run(run1Params);
        const savesAfterRun1 = run1StepSaves.length;
        expect(savesAfterRun1).toBeGreaterThan(0);

        // 2. Reuse the SAME engine for Replay() with PrivateMode=true and NO AgentRunId/AgentRunStepID.
        capturedPromptParams.length = 0;
        const trace = new ComputerUseTrace();
        trace.TestId = 'test-replay-1';
        const step = new TraceStep();
        step.Instruction = 'wait';
        step.Action.Method = 'wait';
        step.Action.DurationMs = 1;
        trace.Steps = [step];

        const replayParams = fastParams({
            PrivateMode: true,
            PersistStepMedia: true,
            ValidationCriteria: ['Page loaded'],
            AgentRunId: undefined,
            AgentRunStepID: undefined,
        });
        const replayResult = await engine.Replay(trace, replayParams);

        // Judge prompt executed during Replay() MUST carry OmitResultAndMessagesInRunLog = true.
        const judgeCalls = capturedPromptParams.filter((c) => c.promptId === fakeJudgePrompt.ID);
        expect(judgeCalls.length).toBeGreaterThan(0);
        expect(judgeCalls.every((c) => c.omitRunLog === true)).toBe(true);

        // Replay() without AgentRunId must NOT leak Run 1's stepTracker.
        expect(run1StepSaves.length).toBe(savesAfterRun1);

        // Replay steps must NOT inherit Run 1's lastPromptRunId.
        expect(replayResult.Steps[0]?.ControllerPromptRunId).toBeUndefined();
    });
});
