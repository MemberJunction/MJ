import { describe, expect, it } from 'vitest';
import { InMemoryDesktopStateStore } from '../contracts/electron-host.js';
import { DesktopAppShell } from '../main/desktop-app-shell.js';
import {
    DesktopRealtimeMiniBarController,
    type RealtimeMiniBarActionType,
    type RealtimeMiniBarState,
} from '../main/desktop-companion-windows.js';
import { CreateDefaultLocalAssetProtocolHandler } from '../main/electron-main.js';
import { DEFAULT_SHELL_CONTENT_SECURITY_POLICY } from '../main/local-asset-protocol.js';
import { DesktopTrayController, PinnedDesktopWidgetsManager } from '../main/tray-and-pinned-widgets.js';
import {
    FakeBrowserWindowFactory,
    FakeElectronAppHost,
    FakeProtocolHost,
    FakeScreenHost,
    FakeTrayHost,
} from './test-fakes.js';

describe('Bundled Companion Surfaces & Quick Summon / Tray / Mini-Bar Lifecycle', () => {
    it('serves real bundled quick-summon.html, tray.html, widget.html, and mini-bar.html from app://mj-shell with strict CSP and zero 404s', async () => {
        const handler = await CreateDefaultLocalAssetProtocolHandler();
        const surfaces = [
            { Url: 'app://mj-shell/quick-summon.html', Meta: 'quick-summon' },
            { Url: 'app://mj-shell/tray.html', Meta: 'tray' },
            { Url: 'app://mj-shell/mini-bar.html', Meta: 'mini-bar' },
            { Url: 'app://mj-shell/widget.html', Meta: 'widget' },
            { Url: 'app://mj-shell/widget.html#/widget/kpi-revenue', Meta: 'widget' },
        ];

        for (const surface of surfaces) {
            const res = await handler.HandleRequest({ Url: surface.Url, Method: 'GET' });
            expect(res.StatusCode, `Expected 200 OK for ${surface.Url}`).toBe(200);
            expect(res.Headers['Content-Type']).toContain('text/html');
            expect(res.Headers['Content-Security-Policy']).toBe(DEFAULT_SHELL_CONTENT_SECURITY_POLICY);
            expect(res.Headers['X-MJ-SRI-Verified']).toMatch(/^sha384-/);
            const html = new TextDecoder().decode(res.Body);
            expect(html).toContain(`<meta name="mj-desktop-surface" content="${surface.Meta}" />`);
            expect(html).not.toMatch(/<script(?:\s[^>]*)?>[\s\S]+?<\/script>/);
        }
    });

    it('manages Quick Summon blur dismissal, prompt routing, 1-click voice launch, Tray popover, and Quit', async () => {
        const appHost = new FakeElectronAppHost('darwin', '6.3.0-edge.5');
        const windowFactory = new FakeBrowserWindowFactory();
        const screenHost = new FakeScreenHost();
        const protocolHost = new FakeProtocolHost();
        const assetProtocol = await CreateDefaultLocalAssetProtocolHandler();
        const trayHost = new FakeTrayHost();
        const stateStore = new InMemoryDesktopStateStore();

        let shellRef: DesktopAppShell | null = null;
        const miniBarActions: RealtimeMiniBarActionType[] = [];
        const miniBar = new DesktopRealtimeMiniBarController({
            WindowFactory: windowFactory,
            ScreenHost: screenHost,
            OnAction: (action) => {
                miniBarActions.push(action);
            },
            OnExpandMainWindow: async () => {
                await shellRef?.NavigateMain({ Route: 'chat', VoiceSessionActive: true });
            },
        });

        const tray = new DesktopTrayController({
            TrayHost: trayHost,
            WindowFactory: windowFactory,
            ScreenHost: screenHost,
            OnOpenMainShell: () => void shellRef?.EnsureMainWindow(),
            OnQuickSummon: () => void shellRef?.ToggleQuickSummon(false),
            OnStartVoiceCall: () => void shellRef?.StartVoiceCall(),
            OnQuitApp: () => shellRef?.QuitApp(),
        });

        const pinnedWidgets = new PinnedDesktopWidgetsManager({
            WindowFactory: windowFactory,
            ScreenHost: screenHost,
            StateStore: stateStore,
        });

        const shell = new DesktopAppShell({
            AppHost: appHost,
            WindowFactory: windowFactory,
            ScreenHost: screenHost,
            ProtocolHost: protocolHost,
            AssetProtocol: assetProtocol,
            TrayController: tray,
            PinnedWidgetsManager: pinnedWidgets,
            MiniBarController: miniBar,
        });
        shellRef = shell;
        await shell.Start();

        // Tray context menu includes Talk to Agent, Quick Summon, Open Popover, Open Main, and Quit
        expect(trayHost.MenuItems.map((m) => m.Id)).toContain('tray-talk-to-agent');
        expect(trayHost.MenuItems.map((m) => m.Id)).toContain('tray-quick-summon');
        expect(trayHost.MenuItems.map((m) => m.Id)).toContain('tray-quit');

        // Quick Summon opens on app://mj-shell/quick-summon.html and dismisses cleanly on blur
        const qsWin = await shell.ToggleQuickSummon(false);
        expect(qsWin.IsVisible()).toBe(true);
        const fakeQsWin = windowFactory.CreatedWindows.find((w) => w.Id === qsWin.Id)!;
        expect(fakeQsWin.LoadedUrls[0]).toBe('app://mj-shell/quick-summon.html');
        fakeQsWin.Emit('blur');
        expect(qsWin.IsVisible()).toBe(false);

        // Submitting a prompt routes main window to chat with PromptText
        await shell.ToggleQuickSummon(false);
        await shell.SubmitQuickSummon({
            PromptText: 'Summarize Q4 pipeline health',
            AgentName: 'Northstar Ops',
        });
        expect(qsWin.IsVisible()).toBe(false);
        expect(shell.CurrentNavigation.Route).toBe('chat');
        expect(shell.CurrentNavigation.PromptText).toBe('Summarize Q4 pipeline health');

        // 1-Click Voice Call while unauthenticated focuses MainWindow WITHOUT opening an orphaned Mini-Bar (P1-2)
        await tray.ShowPopover();
        expect(tray.IsPopoverVisible).toBe(true);
        expect(shell.FindWindowById(tray.PopoverWindow!.Id)).toBe(tray.PopoverWindow);

        await shell.StartVoiceCall({ AgentId: 'agent-contoso', AgentName: 'Contoso Assist' });
        expect(tray.IsPopoverVisible).toBe(false);
        expect(miniBar.IsVisible).toBe(false);
        expect(shell.CurrentNavigation.VoiceSessionActive).toBe(true);
        expect(shell.CurrentNavigation.AgentId).toBe('agent-contoso');

        // Once connected, 1-Click Voice Call hides Tray, navigates main window, and opens Floating Realtime Mini-Bar
        miniBar.UpdateCompanionSummary({ ConnectionStatus: 'connected' });
        await tray.ShowPopover();
        await shell.StartVoiceCall({ AgentId: 'agent-contoso', AgentName: 'Contoso Assist' });
        expect(tray.IsPopoverVisible).toBe(false);
        expect(miniBar.IsVisible).toBe(true);
        expect(miniBar.CurrentState.Active).toBe(true);
        expect(miniBar.CurrentState.AgentName).toBe('Contoso Assist');
        expect(shell.FindWindowById(miniBar.MiniBarWindow!.Id)).toBe(miniBar.MiniBarWindow);

        // Pinned widget loads hash-routed app://mj-shell/widget.html#/widget/<id>
        const pinned = await pinnedWidgets.PinWidget({
            PlacementId: 'ops-kpi',
            ComponentName: 'Metrics.Pipeline',
            Title: 'Pipeline KPI',
            SizeClass: 'sm',
            PinMode: 'floating-hud',
            Bounds: { X: 80, Y: 80, Width: 320, Height: 200 },
        });
        const fakePinnedWin = windowFactory.CreatedWindows.find((w) => w.Id === pinned.Window.Id)!;
        expect(fakePinnedWin.LoadedUrls[0]).toBe('app://mj-shell/widget.html#/widget/ops-kpi');

        // QuitApp delegates cleanly to Electron app.quit()
        shell.QuitApp();
        expect(appHost.QuitCount).toBe(1);

        shell.Dispose();
        expect(miniBar.MiniBarWindow).toBeNull();
        expect(miniBarActions).toEqual([]);
    });

    it('manages Floating Realtime Mini-Bar always-on-top lifecycle, auto-show/hide, and control actions', async () => {
        const windowFactory = new FakeBrowserWindowFactory();
        const screenHost = new FakeScreenHost();
        const states: RealtimeMiniBarState[] = [];
        const actions: RealtimeMiniBarActionType[] = [];
        let expandCalls = 0;

        const controller = new DesktopRealtimeMiniBarController({
            WindowFactory: windowFactory,
            ScreenHost: screenHost,
            DesktopControlEnabled: true,
            OnStateChanged: (s) => states.push(s),
            OnAction: (a) => {
                actions.push(a);
            },
            OnExpandMainWindow: () => {
                expandCalls += 1;
            },
        });

        expect(controller.IsVisible).toBe(false);

        // Becoming active auto-creates & shows the always-on-top floating pill window
        await controller.UpdateState({
            Active: true,
            Status: 'connected',
            AgentName: 'Acme Assistant',
            ActiveSpeakerName: 'Alex Rivera',
            MicrophoneEnabled: true,
            CameraEnabled: false,
            ScreenShareEnabled: false,
            AudioLevel: 0.65,
        });

        expect(controller.IsVisible).toBe(true);
        const miniWin = windowFactory.CreatedWindows[0]!;
        expect(miniWin.LoadedUrls[0]).toBe('app://mj-shell/mini-bar.html');
        expect(miniWin.Options.AlwaysOnTop).toBe(true);
        expect(miniWin.Options.AlwaysOnTopLevel).toBe('floating');
        expect(miniWin.Options.Frame).toBe(false);
        expect(miniWin.Options.Transparent).toBe(true);
        expect(miniWin.Options.SkipTaskbar).toBe(true);

        // Toggle mic, camera, screen share, desktop control (1D hook), and expand
        const afterMic = await controller.DispatchAction('toggle-mic');
        expect(afterMic.MicrophoneEnabled).toBe(false);

        const afterCam = await controller.DispatchAction('toggle-camera');
        expect(afterCam.CameraEnabled).toBe(true);

        const afterControl = await controller.DispatchAction('toggle-desktop-control');
        expect(afterControl.DesktopControlActive).toBe(true);

        await controller.DispatchAction('toggle-screen-share');
        await controller.DispatchAction('expand-main');
        expect(expandCalls).toBe(1);

        // Hang up resets state, clears StartedAtEpochMs, and hides mini-bar (P2-2)
        const afterHangup = await controller.DispatchAction('hang-up');
        expect(afterHangup.Active).toBe(false);
        expect(afterHangup.Status).toBe('disconnected');
        expect(afterHangup.DesktopControlActive).toBe(false);
        expect(afterHangup.StartedAtEpochMs).toBeUndefined();
        expect(controller.IsVisible).toBe(false);

        // Starting a second call gets a fresh StartedAtEpochMs rather than inheriting the first call's timestamp (P2-2)
        const firstStartedAt = states[0]!.StartedAtEpochMs!;
        await new Promise((r) => setTimeout(r, 10));
        const secondCall = await controller.UpdateState({ Active: true, Status: 'connected', AgentName: 'Second Agent' });
        expect(secondCall.StartedAtEpochMs).toBeDefined();
        expect(secondCall.StartedAtEpochMs!).toBeGreaterThan(firstStartedAt);

        const afterInactivePatch = await controller.UpdateState({ Active: false, Status: 'disconnected' });
        expect(afterInactivePatch.StartedAtEpochMs).toBeUndefined();

        expect(actions).toEqual([
            'toggle-mic',
            'toggle-camera',
            'toggle-desktop-control',
            'toggle-screen-share',
            'expand-main',
            'hang-up',
        ]);
        expect(states.length).toBeGreaterThanOrEqual(6);

        // Companion summary mirroring works cleanly (including Theme sync for companion windows — P2-3)
        const summary = controller.UpdateCompanionSummary({
            ConnectionStatus: 'connected',
            Theme: 'dark',
            UserName: 'Alex Rivera',
            ServerUrl: 'https://api.northstar.example/graphql',
            AvailableAgents: [{ Id: 'agent-1', Name: 'Northstar Ops' }],
            UnreadNotificationCount: 2,
        });
        expect(summary.ConnectionStatus).toBe('connected');
        expect(summary.Theme).toBe('dark');
        expect(summary.AvailableAgents).toHaveLength(1);
        expect(summary.UnreadNotificationCount).toBe(2);

        controller.Dispose();
        expect(controller.MiniBarWindow).toBeNull();
    });
});
