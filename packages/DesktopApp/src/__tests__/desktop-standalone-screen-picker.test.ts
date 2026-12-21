/**
 * Standalone screen-share picker for external `--url` shells, and the narrow preload that serves it.
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { JsonObject, JsonValue } from '@memberjunction/interactive-component-types';
import type {
    ElectronContextBridgeHost,
    ElectronDisplayMediaGrant,
    ElectronIpcRendererHost,
} from '../contracts/electron-host.js';
import { DesktopMediaPermissionsManager, type DesktopDisplayPickerRequestPayload } from '../main/desktop-media-permissions.js';
import {
    CreateDisplayPickerLaunchBinding,
    DesktopStandaloneScreenPickerController,
    IsBundledDesktopShellTarget,
} from '../main/desktop-standalone-screen-picker.js';
import { DESKTOP_IPC_CHANNELS, DesktopSecurityError, type PreloadFrameContext } from '../preload/desktop-preload-bridge.js';
import {
    AssertScreenPickerFrame,
    RegisterScreenPickerPreloadBridge,
    SCREEN_PICKER_BRIDGE_GLOBAL_KEY,
    ValidateScreenPickerChannel,
    type ScreenPickerPreloadApi,
} from '../preload/screen-picker-preload.js';
import { FakeBrowserWindowFactory, FakeDesktopCapturerHost, FakeScreenHost, FakeSessionPermissionsHost } from './test-fakes.js';

const SAMPLE_PNG_DATA_URL =
    'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==';
const PICKER_PRELOAD = '/opt/memberjunction/dist/preload/screen-picker-preload.cjs';
const EXTERNAL_URL = 'http://127.0.0.1:4221/app/managed-it';
const RENDERER_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '../renderer');

const TRUSTED_PICKER_FRAME: PreloadFrameContext = {
    Origin: 'app://mj-shell',
    Href: 'app://mj-shell/screen-picker.html',
    IsTopFrame: true,
};

class RecordingContextBridge implements ElectronContextBridgeHost {
    public readonly Exposed: Array<{ Key: string; Api: object }> = [];

    public ExposeInMainWorld<T extends object>(apiKey: string, api: Readonly<T>): void {
        this.Exposed.push({ Key: apiKey, Api: api });
    }
}

class RecordingIpcRenderer implements ElectronIpcRendererHost {
    public readonly Invokes: Array<{ Channel: string; Payload: JsonValue | undefined }> = [];
    private readonly listeners = new Map<string, Set<(payload: JsonValue | undefined) => void>>();

    public async Invoke(channel: string, payload?: JsonValue): Promise<JsonValue | void> {
        this.Invokes.push({ Channel: channel, Payload: payload });
        return true;
    }

    public Send(): void {
        throw new Error('Screen picker preload must not send fire-and-forget IPC.');
    }

    public On(channel: string, listener: (payload: JsonValue | undefined) => void): () => void {
        const set = this.listeners.get(channel) ?? new Set();
        set.add(listener);
        this.listeners.set(channel, set);
        return () => set.delete(listener);
    }
}

function sampleRequest(requestId: string): DesktopDisplayPickerRequestPayload {
    return {
        RequestId: requestId,
        AudioRequested: true,
        Sources: [
            {
                Id: 'screen:1:0',
                Name: 'Primary Display',
                Kind: 'screen',
                DisplayId: '1',
                ThumbnailDataUrl: SAMPLE_PNG_DATA_URL,
            },
            {
                Id: 'window:9:0',
                Name: 'Notes',
                Kind: 'window',
                ThumbnailDataUrl: SAMPLE_PNG_DATA_URL,
            },
        ],
    };
}

describe('standalone screen picker launch binding', () => {
    afterEach(() => {
        vi.useRealTimers();
    });

    it('treats only app://mj-shell targets as the bundled renderer', () => {
        expect(IsBundledDesktopShellTarget('app://mj-shell/index.html')).toBe(true);
        expect(IsBundledDesktopShellTarget('app://mj-shell/desktop-preview.html')).toBe(true);
        expect(IsBundledDesktopShellTarget('app://mj-shell/offline.html')).toBe(true);
        expect(IsBundledDesktopShellTarget(EXTERNAL_URL)).toBe(false);
        expect(IsBundledDesktopShellTarget('https://example.com/app')).toBe(false);
        expect(IsBundledDesktopShellTarget('app://evil-host/index.html')).toBe(false);
        expect(IsBundledDesktopShellTarget('not a url')).toBe(false);
    });

    it('refuses an external --url shell with no standalone picker', () => {
        expect(() =>
            CreateDisplayPickerLaunchBinding({
                TargetUrl: EXTERNAL_URL,
                EmitRequested: () => undefined,
                EmitDismissed: () => undefined,
            })
        ).toThrow(DesktopSecurityError);
    });

    it('keeps bundled app://mj-shell on the renderer IPC path and does not open a picker window', () => {
        const factory = new FakeBrowserWindowFactory();
        const present = vi.fn();
        const emitRequested = vi.fn();
        const binding = CreateDisplayPickerLaunchBinding({
            TargetUrl: 'app://mj-shell/index.html',
            EmitRequested: emitRequested,
            EmitDismissed: () => undefined,
            StandalonePicker: {
                Present: present,
                Dismiss: () => undefined,
                Dispose: () => undefined,
            },
        });
        binding.HandleRequested(sampleRequest('bundled-req'));
        expect(emitRequested).toHaveBeenCalledTimes(1);
        expect(present).not.toHaveBeenCalled();
        expect(factory.CreatedWindows).toHaveLength(0);
    });

    it('opens the standalone picker for --url mode, shares only on explicit resolve, and cancels on close or timeout', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        const sessionHost = new FakeSessionPermissionsHost();
        const capturer = new FakeDesktopCapturerHost();
        const rawScreen = { id: 'screen:1:0' };
        capturer.Sources = [
            {
                Id: 'screen:1:0',
                Name: 'Primary Display',
                DisplayId: '1',
                ThumbnailDataUrl: SAMPLE_PNG_DATA_URL,
                RawSourceHandle: rawScreen,
            },
            {
                Id: 'window:9:0',
                Name: 'Notes',
                ThumbnailDataUrl: SAMPLE_PNG_DATA_URL,
                RawSourceHandle: { id: 'window:9:0' },
            },
        ];
        const factory = new FakeBrowserWindowFactory();
        const screen = new FakeScreenHost();
        const emitted: DesktopDisplayPickerRequestPayload[] = [];
        const dismissed: string[] = [];
        let manager!: DesktopMediaPermissionsManager;
        const picker = new DesktopStandaloneScreenPickerController({
            WindowFactory: factory,
            ScreenHost: screen,
            PreloadScriptPath: PICKER_PRELOAD,
            CancelSelection: (requestId, reason) => manager.CancelDisplaySelection(requestId, reason),
        });
        const binding = CreateDisplayPickerLaunchBinding({
            TargetUrl: EXTERNAL_URL,
            EmitRequested: (request) => emitted.push(request),
            EmitDismissed: (event) => dismissed.push(event.Reason),
            StandalonePicker: picker,
        });
        manager = new DesktopMediaPermissionsManager({
            Platform: 'darwin',
            AllowedOrigins: new Set(['app://mj-shell', 'http://127.0.0.1:4221']),
            SessionPermissionsHost: sessionHost,
            DesktopCapturerHost: capturer,
            PickerTimeoutMs: 50,
            OnDisplayPickerRequested: (request) => binding.HandleRequested(request),
            OnDisplayPickerDismissed: (event) => binding.HandleDismissed(event),
        });
        manager.InstallSessionHandlers();

        const shareGrants: ElectronDisplayMediaGrant[] = [];
        await sessionHost.DisplayMediaRequestHandler?.(
            { Origin: 'http://127.0.0.1:4221', VideoRequested: true, AudioRequested: true },
            (grant) => shareGrants.push(grant)
        );
        // Present() awaits LoadURL, which settles one microtask after the display-media handler.
        await Promise.resolve();
        expect(shareGrants).toEqual([]);
        expect(emitted).toEqual([]);
        expect(factory.CreatedWindows).toHaveLength(1);
        const win = factory.CreatedWindows[0]!;
        expect(win.LoadedUrls).toEqual(['app://mj-shell/screen-picker.html']);
        expect(win.Visible).toBe(true);
        expect(win.Options.WebPreferences).toMatchObject({
            ContextIsolation: true,
            NodeIntegration: false,
            Sandbox: true,
            WebSecurity: true,
            AllowRunningInsecureContent: false,
        });
        expect(win.Options.WebPreferences.Preload?.endsWith('screen-picker-preload.cjs')).toBe(true);
        expect(win.SentMessages).toHaveLength(1);
        expect(win.SentMessages[0]?.Channel).toBe(DESKTOP_IPC_CHANNELS.MediaDisplayPickerRequested);
        const payload = win.SentMessages[0]?.Payload as JsonObject;
        expect(payload.RequestId).toEqual(expect.any(String));
        expect(payload.AudioRequested).toBe(true);
        const requestId = String(payload.RequestId);

        expect(manager.ResolveDisplaySelection(requestId, 'screen:1:0', true)).toBe(true);
        expect(shareGrants).toEqual([{ Video: rawScreen, Audio: 'loopback' }]);
        expect(win.Destroyed).toBe(true);
        expect(dismissed).toEqual(['selected']);

        const cancelGrants: ElectronDisplayMediaGrant[] = [];
        await sessionHost.DisplayMediaRequestHandler?.(
            { Origin: 'http://127.0.0.1:4221', VideoRequested: true, AudioRequested: false },
            (grant) => cancelGrants.push(grant)
        );
        await Promise.resolve();
        expect(cancelGrants).toEqual([]);
        const cancelWindow = factory.CreatedWindows[1]!;
        cancelWindow.Close();
        expect(cancelGrants).toEqual([{}]);
        expect(cancelWindow.Destroyed).toBe(true);
        expect(dismissed).toContain('cancelled');

        const timeoutGrants: ElectronDisplayMediaGrant[] = [];
        await sessionHost.DisplayMediaRequestHandler?.(
            { Origin: 'http://127.0.0.1:4221', VideoRequested: true, AudioRequested: false },
            (grant) => timeoutGrants.push(grant)
        );
        await Promise.resolve();
        expect(timeoutGrants).toEqual([]);
        await vi.advanceTimersByTimeAsync(50);
        expect(timeoutGrants).toEqual([{}]);
        expect(factory.CreatedWindows[2]?.Destroyed).toBe(true);
        expect(dismissed).toContain('timeout');

        binding.Dispose();
        binding.Dispose();
        expect(manager.PendingPickerCount).toBe(0);
    });

    it('rejects a full desktop preload and a non-picker document URL', () => {
        const factory = new FakeBrowserWindowFactory();
        expect(
            () =>
                new DesktopStandaloneScreenPickerController({
                    WindowFactory: factory,
                    ScreenHost: new FakeScreenHost(),
                    PreloadScriptPath: '/opt/memberjunction/dist/preload/electron-preload.cjs',
                    CancelSelection: () => false,
                })
        ).toThrow(DesktopSecurityError);
        expect(
            () =>
                new DesktopStandaloneScreenPickerController({
                    WindowFactory: factory,
                    ScreenHost: new FakeScreenHost(),
                    PreloadScriptPath: PICKER_PRELOAD,
                    PickerUrl: 'https://evil.example/screen-picker.html',
                    CancelSelection: () => false,
                })
        ).toThrow(DesktopSecurityError);
        expect(factory.CreatedWindows).toHaveLength(0);
    });
});

describe('screen picker preload boundary', () => {
    it('exposes only mjScreenPicker on the exact picker document and refuses other channels and frames', async () => {
        expect(DESKTOP_IPC_CHANNELS.MediaSelectDisplaySource).toBe('mj:media:select-display-source');
        expect(DESKTOP_IPC_CHANNELS.MediaCancelDisplaySelection).toBe('mj:media:cancel-display-selection');
        expect(DESKTOP_IPC_CHANNELS.MediaDisplayPickerRequested).toBe('mj:media:display-picker-requested');
        expect(DESKTOP_IPC_CHANNELS.MediaDisplayPickerDismissed).toBe('mj:media:display-picker-dismissed');

        expect(() => ValidateScreenPickerChannel(DESKTOP_IPC_CHANNELS.ControlExecuteAction)).toThrow(DesktopSecurityError);
        expect(() => ValidateScreenPickerChannel('mj:auth:get-session')).toThrow(DesktopSecurityError);

        const deniedFrames: Array<PreloadFrameContext | null> = [
            null,
            { Origin: 'app://mj-shell', Href: 'app://mj-shell/screen-picker.html', IsTopFrame: false },
            { Origin: 'app://evil-host', Href: 'app://evil-host/screen-picker.html', IsTopFrame: true },
            { Origin: 'app://mj-shell.evil', Href: 'app://mj-shell.evil/screen-picker.html', IsTopFrame: true },
            { Origin: 'null', Href: 'app://mj-shell/screen-picker.html', IsTopFrame: true },
            { Origin: 'app://mj-shell', Href: 'app://mj-shell/index.html', IsTopFrame: true },
            { Origin: 'app://mj-shell', Href: 'app://user@mj-shell/screen-picker.html', IsTopFrame: true },
            { Origin: 'APP://mj-shell', Href: 'app://mj-shell/screen-picker.html', IsTopFrame: true },
        ];
        for (const frame of deniedFrames) {
            expect(() => AssertScreenPickerFrame(frame)).toThrow(DesktopSecurityError);
        }

        const bridge = new RecordingContextBridge();
        const ipc = new RecordingIpcRenderer();
        const api = RegisterScreenPickerPreloadBridge({
            ContextBridge: bridge,
            IpcRenderer: ipc,
            FrameContext: TRUSTED_PICKER_FRAME,
        });
        expect(bridge.Exposed).toHaveLength(1);
        expect(bridge.Exposed[0]?.Key).toBe(SCREEN_PICKER_BRIDGE_GLOBAL_KEY);
        expect(SCREEN_PICKER_BRIDGE_GLOBAL_KEY).not.toBe('mjDesktopBridge');
        expect(Object.keys(bridge.Exposed[0]?.Api ?? {}).sort()).toEqual([
            'Cancel',
            'OnDisplayPickerDismissed',
            'OnDisplayPickerRequested',
            'Share',
        ]);

        const pickerApi = api as ScreenPickerPreloadApi;
        await expect(pickerApi.Share('req-1', 'screen:1:0', false)).resolves.toBe(true);
        expect(ipc.Invokes[0]).toEqual({
            Channel: DESKTOP_IPC_CHANNELS.MediaSelectDisplaySource,
            Payload: { RequestId: 'req-1', SourceId: 'screen:1:0', IncludeAudio: false },
        });
        await expect(pickerApi.Share('req-1', 'javascript:alert(1)', true)).rejects.toThrow(DesktopSecurityError);
        expect(ipc.Invokes).toHaveLength(1);
        await expect(pickerApi.Cancel('req-1')).resolves.toBe(true);
        expect(ipc.Invokes[1]).toEqual({
            Channel: DESKTOP_IPC_CHANNELS.MediaCancelDisplaySelection,
            Payload: 'req-1',
        });
    });

    it('ships a picker document that builds thumbnails with textContent and never auto-shares', () => {
        const html = readFileSync(resolve(RENDERER_DIR, 'screen-picker.html'), 'utf8');
        const script = readFileSync(resolve(RENDERER_DIR, 'screen-picker.js'), 'utf8');
        expect(html).toContain('screen-picker.js');
        expect(html).toContain('Share your screen');
        expect(html).not.toContain('innerHTML');
        expect(script).not.toContain('innerHTML');
        expect(script).not.toContain('insertAdjacentHTML');
        expect(script).not.toContain('dblclick');
        expect(script).toContain('textContent');
        expect(script).toContain('data:image');
        expect(html).not.toMatch(/script-src[^;]*unsafe-inline/);
        expect(html).not.toContain('unsafe-eval');
        expect(script).toContain("bridge.Share");
        expect(script).toContain("bridge.Cancel");
    });
});
