import { describe, it, expect } from 'vitest';
import { ComputerUseEngine } from '../engine/ComputerUseEngine.js';
import { BaseBrowserAdapter } from '../browser/BaseBrowserAdapter.js';
import { BrowserAction, ActionExecutionResult, CookieEntry } from '../types/browser.js';
import { RunComputerUseParams } from '../types/params.js';
import { AppProfile, SettleConfig } from '../types/app-profile.js';
import {
    ControllerPromptRequest,
    ControllerPromptResponse,
    JudgePromptRequest,
    JudgePromptResponse,
} from '../types/controller.js';

/** Adapter whose start page changes its own URL a moment after it loads, like a saved new record. */
class LateUrlAdapter extends BaseBrowserAdapter {
    public Url = 'http://localhost:4200';
    public async Launch(): Promise<void> {}
    public async Close(): Promise<void> {}
    public async Navigate(url: string): Promise<void> {
        this.Url = url;
        setTimeout(() => { this.Url = 'http://localhost:4200/app/record/ID%7C42'; }, 40);
    }
    public async CaptureScreenshot(): Promise<string> { return 'FAKE'; }
    public async ExecuteAction(action: BrowserAction): Promise<ActionExecutionResult> {
        const r = new ActionExecutionResult(action);
        r.Success = true;
        return r;
    }
    public async SetExtraHeaders(): Promise<void> {}
    public async SetCookies(_c: CookieEntry[]): Promise<void> {}
    public async SetLocalStorage(): Promise<void> {}
    public get CurrentUrl(): string { return this.Url; }
    public get IsOpen(): boolean { return true; }
    public get ViewportWidth(): number { return 1280; }
    public get ViewportHeight(): number { return 720; }
}

/** Engine that asks for judgement at step 1, which ends the run. */
class OneStepEngine extends ComputerUseEngine {
    protected async executeControllerPrompt(_request: ControllerPromptRequest): Promise<ControllerPromptResponse> {
        const resp = new ControllerPromptResponse();
        resp.RequestJudgement = true;
        resp.Reasoning = 'checking';
        return resp;
    }
    protected async executeJudgePrompt(_request: JudgePromptRequest): Promise<JudgePromptResponse> {
        const resp = new JudgePromptResponse();
        resp.RawResponse = JSON.stringify({ done: true, confidence: 1, reason: 'ok' });
        return resp;
    }
}

describe('ComputerUseEngine step entry URL', () => {
    it('is the URL of the page the controller saw, read after the page settles', async () => {
        const engine = new OneStepEngine();
        engine.SetBrowserAdapter(new LateUrlAdapter());
        const params = new RunComputerUseParams();
        params.Goal = 'entry url';
        params.StartUrl = 'http://localhost:4200/app/record/new';
        const profile = new AppProfile();
        const settle = new SettleConfig();
        settle.MinWaitMs = 120; settle.MaxWaitMs = 300; settle.PollMs = 5; settle.NetworkIdleCapMs = 5;
        profile.Settle = settle;
        params.AppProfile = profile;

        const result = await engine.Run(params);

        expect(result.Steps[0].UrlBefore).toBe('http://localhost:4200/app/record/ID%7C42');
    });
});
