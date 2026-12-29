import { createServer, type Server } from 'node:http';
import { describe, expect, it } from 'vitest';
import { chromium } from 'playwright';
import {
    BrowserConfig,
    ClickElementAction,
    ComputerUseEngine,
    ControllerPromptResponse,
    JudgePromptResponse,
    PlaywrightBrowserAdapter,
    RunComputerUseParams,
    SanitizedTrajectoryWriter,
    SerializeInteractiveElements,
    type ControllerPromptRequest,
    type InteractiveElement,
    type JudgePromptRequest,
    type TrajectoryEvent,
} from '../index.js';

function startFixtureServer(): Promise<{ Server: Server; Url: string }> {
    return new Promise((resolve) => {
        const srv = createServer((_req, res) => {
            res.writeHead(200, { 'Content-Type': 'text/html' });
            res.end(`<!doctype html><html><head><title>Initial</title></head><body>
                <h1 id="status">Basic</h1>
                <input id="pw" type="password" name="password" value="CANARY_PW_999" aria-label="Password" />
                <button id="save" onclick="document.body.style.background='#1d4ed8';document.title='Changed';document.getElementById('status').textContent='Enterprise';this.textContent='Saved'">Save</button>
            </body></html>`);
        });
        srv.listen(0, '127.0.0.1', () => {
            const addr = srv.address();
            const port = typeof addr === 'object' && addr ? addr.port : 0;
            resolve({ Server: srv, Url: `http://127.0.0.1:${port}` });
        });
    });
}

const RUN_BROWSER = process.env.RUN_BROWSER_INTEGRATION === '1';

describe('Phase 1A · Perception secret redaction (unit)', () => {
    it('redacts password values in SerializeInteractiveElements', () => {
        const pwElement: InteractiveElement = {
            Index: 0,
            Role: 'textbox',
            Name: 'Password',
            Selector: 'input[type="password"]',
            Value: 'CANARY_SECRET_PASSWORD_777',
            Disabled: false,
            Scrollable: false,
        };
        const serialized = SerializeInteractiveElements([pwElement]);
        expect(serialized).not.toContain('CANARY_SECRET_PASSWORD_777');
    });
});

describe.skipIf(!RUN_BROWSER)('Phase 1A · Core ComputerUseEngine regressions (G3, G17, G19, Core Reuse Gate)', () => {
    it('G3 & G17: judge and FinalScreenshot see the POST-CLICK frame, and borrowed watched page survives across two goals', async () => {
        const { Server, Url } = await startFixtureServer();
        const browserServer = await chromium.launchServer({ headless: true });
        const adapter = new PlaywrightBrowserAdapter();

        let beforeFrame = '';
        let afterFrame = '';
        let judgeSawFrame = '';

        class ScriptedEngine extends ComputerUseEngine {
            protected override async executeControllerPrompt(req: ControllerPromptRequest): Promise<ControllerPromptResponse> {
                const match = req.InteractiveElements?.match(/\[(\d+)\]\*? button "Save"/);
                const click = new ClickElementAction();
                click.Index = match ? Number(match[1]) : 0;
                const resp = new ControllerPromptResponse();
                resp.Actions = [click];
                resp.RequestJudgement = true;
                return resp;
            }
            protected override async executeJudgePrompt(req: JudgePromptRequest): Promise<JudgePromptResponse> {
                afterFrame = await adapter.CaptureScreenshot();
                judgeSawFrame = req.CurrentScreenshot;
                const resp = new JudgePromptResponse();
                resp.RawResponse = JSON.stringify({ done: true, confidence: 1, reason: 'Saved verified' });
                return resp;
            }
        }

        try {
            const cfg = new BrowserConfig();
            cfg.Connect = browserServer.wsEndpoint();
            await adapter.Launch(cfg);
            await adapter.Navigate(Url);
            beforeFrame = await adapter.CaptureScreenshot();

            const engine = new ScriptedEngine();
            engine.SetBrowserAdapter(adapter, 'borrowed');
            const params = new RunComputerUseParams();
            params.Goal = 'Click Save';
            params.MaxSteps = 1;
            params.ElementGrounding = true;

            const result = await engine.Run(params);
            expect(result.Success).toBe(true);
            expect(afterFrame).not.toBe(beforeFrame);
            // G3: judge and final result MUST receive the post-click frame, NEVER the pre-click frame!
            expect(judgeSawFrame).not.toBe(beforeFrame);
            expect(result.FinalScreenshot).not.toBe(beforeFrame);

            // G17: borrowed watched page MUST still be open and retain changed title/DOM state!
            expect(adapter.IsOpen).toBe(true);
            expect(await adapter.GetTitle()).toBe('Changed');
        } finally {
            await adapter.Close();
            await browserServer.close();
            Server.close();
        }
    }, 30_000);

    it('G19: structured_only mode completes without capturing ANY pixels, and private password values are redacted', async () => {
        // Private field value redaction in SerializeInteractiveElements
        const pwElement: InteractiveElement = {
            Index: 0,
            Role: 'textbox',
            Name: 'Password',
            Selector: 'input[type="password"]',
            Value: 'CANARY_SECRET_PASSWORD_777',
            Disabled: false,
            Scrollable: false,
        };
        const serialized = SerializeInteractiveElements([pwElement]);
        expect(serialized).not.toContain('CANARY_SECRET_PASSWORD_777');

        const { Server, Url } = await startFixtureServer();
        const browserServer = await chromium.launchServer({ headless: true });
        const adapter = new PlaywrightBrowserAdapter();
        let screenshotCalls = 0;
        const events: TrajectoryEvent[] = [];
        const writer = new SanitizedTrajectoryWriter();

        class StateOnlyEngine extends ComputerUseEngine {
            protected override async executeControllerPrompt(req: ControllerPromptRequest): Promise<ControllerPromptResponse> {
                expect(req.CurrentScreenshot).toBe('');
                const match = req.InteractiveElements?.match(/\[(\d+)\]\*? button "Save"/);
                expect(match).toBeTruthy();
                const click = new ClickElementAction();
                click.Index = Number(match![1]);
                const resp = new ControllerPromptResponse();
                resp.Actions = [click];
                resp.RequestJudgement = true;
                return resp;
            }
            protected override async executeJudgePrompt(req: JudgePromptRequest): Promise<JudgePromptResponse> {
                expect(req.CurrentScreenshot).toBe('');
                const resp = new JudgePromptResponse();
                resp.RawResponse = JSON.stringify({ done: true, confidence: 1, reason: 'Verified via DOM state' });
                return resp;
            }
        }

        try {
            const cfg = new BrowserConfig();
            cfg.Connect = browserServer.wsEndpoint();
            await adapter.Launch(cfg);
            await adapter.Navigate(Url);

            // Make CaptureScreenshot throw to prove ZERO pixel reads occur in structured_only mode!
            adapter.CaptureScreenshot = async () => {
                screenshotCalls += 1;
                throw new Error('CaptureScreenshot must not be called in structured_only mode');
            };

            const engine = new StateOnlyEngine();
            engine.SetBrowserAdapter(adapter, 'borrowed');
            const params = new RunComputerUseParams();
            params.Goal = 'Click Save without screenshots';
            params.MaxSteps = 1;
            params.ObservationMode = 'structured_only';
            params.StrictControlPolicy = true;
            params.TrajectoryWriter = writer;
            params.GuardedStepObserver = {
                OnEvent: (evt) => events.push(evt),
            };

            const result = await engine.Run(params);
            expect(screenshotCalls).toBe(0);
            expect(result.Success).toBe(true);
            expect(await adapter.GetTitle()).toBe('Changed');
            expect(result.SafeProjection?.SchemaVersion).toBe(1);
            expect(result.SafeProjection?.PixelFramesCaptured).toBe(0);
            expect(result.SafeProjection?.Completion.Status).toBe('verified_done');
            expect(events.length).toBeGreaterThan(0);
            expect(writer.GetBufferedLines().length).toBeGreaterThan(0);
        } finally {
            await adapter.Close();
            await browserServer.close();
            Server.close();
        }
    }, 30_000);
});
