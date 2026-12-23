import { describe, it, expect } from 'vitest';
import { PNG } from 'pngjs';
import { ComputerUseEngine } from '../engine/ComputerUseEngine.js';
import { BaseBrowserAdapter } from '../browser/BaseBrowserAdapter.js';
import { BrowserAction, ActionExecutionResult, CookieEntry } from '../types/browser.js';
import { RunComputerUseParams, RunCheckpoint } from '../types/params.js';
import { AppProfile, SettleConfig } from '../types/app-profile.js';
import {
    ControllerPromptRequest,
    ControllerPromptResponse,
    JudgePromptRequest,
    JudgePromptResponse,
} from '../types/controller.js';
import { JudgeVerdictCache } from '../engine/verdict.js';

function makeStaticPng(): string {
    const png = new PNG({ width: 32, height: 24 });
    for (let y = 0; y < 24; y++) {
        for (let x = 0; x < 32; x++) {
            const idx = (y * 32 + x) * 4;
            const v = Math.round((x / 31) * 255);
            png.data[idx] = v;
            png.data[idx + 1] = v;
            png.data[idx + 2] = v;
            png.data[idx + 3] = 255;
        }
    }
    return PNG.sync.write(png).toString('base64');
}

const STATIC_PNG = makeStaticPng();

class StaticFrameAdapter extends BaseBrowserAdapter {
    public Url = 'http://localhost:4200/tour';
    public async Launch(): Promise<void> {}
    public async Close(): Promise<void> {}
    public async Navigate(url: string): Promise<void> {
        this.Url = url;
    }
    public async CaptureScreenshot(): Promise<string> {
        return STATIC_PNG;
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

class CheckpointTourEngine extends ComputerUseEngine {
    public judgeCalls: Array<string[] | undefined> = [];

    protected override async executeControllerPrompt(
        request: ControllerPromptRequest
    ): Promise<ControllerPromptResponse> {
        const resp = new ControllerPromptResponse();
        if (request.StepNumber === 1) {
            resp.Reasoning = 'Reached cpA';
            resp.CheckpointReached = 'cpA';
        } else {
            resp.Reasoning = 'Reached cpB';
            resp.CheckpointReached = 'cpB';
        }
        return resp;
    }

    protected override async executeJudgePrompt(
        request: JudgePromptRequest
    ): Promise<JudgePromptResponse> {
        this.judgeCalls.push(request.ValidationCriteria ? [...request.ValidationCriteria] : undefined);
        const resp = new JudgePromptResponse();
        const isCpA = request.ValidationCriteria?.includes('Panel A visible');
        resp.RawResponse = JSON.stringify({
            done: Boolean(isCpA),
            confidence: 0.95,
            reason: isCpA ? 'Panel A is visible' : 'Panel B is NOT visible',
            criteriaVerdicts: (request.ValidationCriteria ?? []).map((criterion) => ({
                criterion,
                met: Boolean(isCpA),
                evidence: isCpA ? 'saw A' : 'missing B',
            })),
        });
        return resp;
    }
}

describe('ComputerUseEngine checkpoint tour judge-verdict cache isolation', () => {
    it('does not serve cpA cached verdict when judging cpB on the same URL and screenshot hash', async () => {
        const engine = new CheckpointTourEngine();
        engine.SetBrowserAdapter(new StaticFrameAdapter());
        engine.SetJudgeCache(new JudgeVerdictCache());

        const params = new RunComputerUseParams();
        params.Goal = 'Verify Panel A and Panel B';
        params.StartUrl = 'http://localhost:4200/tour';
        params.MaxSteps = 2;

        const cpA = new RunCheckpoint();
        cpA.Name = 'cpA';
        cpA.Instruction = 'Open Panel A';
        cpA.VisualCriteria = ['Panel A visible'];

        const cpB = new RunCheckpoint();
        cpB.Name = 'cpB';
        cpB.Instruction = 'Open Panel B';
        cpB.VisualCriteria = ['Panel B visible'];

        params.Checkpoints = [cpA, cpB];

        const profile = new AppProfile();
        const settle = new SettleConfig();
        settle.MaxWaitMs = 20;
        settle.PollMs = 5;
        settle.NetworkIdleCapMs = 5;
        settle.MinWaitMs = 0;
        profile.Settle = settle;
        params.AppProfile = profile;

        const result = await engine.Run(params);

        // Both checkpoints must be judged separately — cpB must NOT get cpA's cached verdict.
        expect(engine.judgeCalls).toHaveLength(2);
        expect(engine.judgeCalls[0]).toEqual(['Panel A visible']);
        expect(engine.judgeCalls[1]).toEqual(['Panel B visible']);
        expect(result.Status).toBe('MaxStepsReached');
        expect(result.Success).toBe(false);
    });
});
