import { describe, expect, it, vi } from 'vitest';
import type { ElectronDisplayMediaGrant, RawDesktopCaptureSource } from '../contracts/electron-host.js';
import {
    ALLOWED_SESSION_MEDIA_PERMISSIONS,
    BuildExcludedCaptureWindowTitles,
    ClassifyDesktopCaptureSourceKind,
    DesktopMediaPermissionsManager,
    EvaluateSessionPermission,
    ResolveSystemPreferencesUrl,
    SanitizeCaptureImageDataUrl,
    SanitizeDesktopCapturerSources,
    type DesktopDisplayPickerDismissedPayload,
    type DesktopDisplayPickerRequestPayload,
} from '../main/desktop-media-permissions.js';
import {
    COMPANION_SURFACE_DOCUMENTS,
    CreateElectronSessionPermissionsHost,
    type RawElectronSessionInstance,
} from '../main/electron-main.js';
import { ALLOWED_SHELL_ORIGINS, DesktopSecurityError } from '../preload/desktop-preload-bridge.js';
import {
    FakeDesktopCapturerHost,
    FakeSessionPermissionsHost,
    FakeShellExternalHost,
    FakeSystemPreferencesHost,
} from './test-fakes.js';

const SAMPLE_PNG_DATA_URL = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8DwHwAFAAH/iZk9HQAAAABJRU5ErkJggg==';

describe('DesktopMediaPermissionsManager & desktopCapturer sanitization', () => {
    it('scopes session permission requests and checks strictly to trusted app://mj-shell origin and allowlisted media permissions', async () => {
        for (const perm of ALLOWED_SESSION_MEDIA_PERMISSIONS) {
            expect(EvaluateSessionPermission({ Origin: 'app://mj-shell', Permission: perm })).toBe(true);
            expect(EvaluateSessionPermission({ Origin: 'app://mj-shell/index.html', Permission: perm })).toBe(true);
        }

        // Disallowed permissions are rejected even from app://mj-shell
        for (const deniedPerm of ['geolocation', 'usb', 'hid', 'pointerLock', 'openExternal', 'midiSysex']) {
            expect(EvaluateSessionPermission({ Origin: 'app://mj-shell', Permission: deniedPerm })).toBe(false);
        }

        // Untrusted / opaque / static-libs origins are always rejected
        for (const badOrigin of ['null', '', 'app://mj-libs', 'https://evil.example', 'file:///tmp/x.html']) {
            expect(EvaluateSessionPermission({ Origin: badOrigin, Permission: 'media' })).toBe(false);
            expect(EvaluateSessionPermission({ Origin: badOrigin, Permission: 'display-capture' })).toBe(false);
        }

        const sessionHost = new FakeSessionPermissionsHost();
        const manager = new DesktopMediaPermissionsManager({
            Platform: 'darwin',
            AllowedOrigins: ALLOWED_SHELL_ORIGINS,
            SessionPermissionsHost: sessionHost,
        });
        manager.InstallSessionHandlers();
        expect(manager.IsInstalled).toBe(true);
        expect(await sessionHost.PermissionRequestHandler?.({ Origin: 'app://mj-shell', Permission: 'media' })).toBe(true);
        expect(sessionHost.PermissionCheckHandler?.({ Origin: 'app://mj-shell', Permission: 'notifications' })).toBe(true);
        expect(await sessionHost.PermissionRequestHandler?.({ Origin: 'https://untrusted.example', Permission: 'media' })).toBe(false);
        expect(sessionHost.PermissionCheckHandler?.({ Origin: 'null', Permission: 'audioCapture' })).toBe(false);

        manager.Dispose();
        expect(manager.IsInstalled).toBe(false);
        expect(sessionHost.PermissionRequestHandler).toBeNull();
        expect(sessionHost.PermissionCheckHandler).toBeNull();
        expect(sessionHost.DisplayMediaRequestHandler).toBeNull();
    });

    it('sanitizes, filters, deduplicates, and sorts desktopCapturer sources safely', () => {
        expect(ClassifyDesktopCaptureSourceKind('screen:1:0')).toBe('screen');
        expect(ClassifyDesktopCaptureSourceKind('window:42:0')).toBe('window');
        expect(ClassifyDesktopCaptureSourceKind('tab:99')).toBeNull();

        expect(SanitizeCaptureImageDataUrl(SAMPLE_PNG_DATA_URL)).toBe(SAMPLE_PNG_DATA_URL);
        expect(SanitizeCaptureImageDataUrl('javascript:alert(1)')).toBe('');
        expect(SanitizeCaptureImageDataUrl('data:text/html;base64,PHNjcmlwdD4=')).toBe('');
        expect(SanitizeCaptureImageDataUrl('https://cdn.example/img.png')).toBe('');

        const rawSources: RawDesktopCaptureSource[] = [
            {
                Id: 'window:20:0',
                Name: 'Northstar Ops — Code Editor',
                ThumbnailDataUrl: SAMPLE_PNG_DATA_URL,
                AppIconDataUrl: SAMPLE_PNG_DATA_URL,
                RawSourceHandle: { id: 'window:20:0' },
            },
            {
                Id: 'window:21:0',
                Name: 'MemberJunction Realtime Mini-Bar',
                ThumbnailDataUrl: SAMPLE_PNG_DATA_URL,
                RawSourceHandle: { id: 'window:21:0' },
            },
            {
                Id: 'window:22:0',
                Name: 'MemberJunction Quick Chat & Voice',
                ThumbnailDataUrl: SAMPLE_PNG_DATA_URL,
                RawSourceHandle: { id: 'window:22:0' },
            },
            {
                Id: 'screen:1:0',
                Name: 'Built-in Retina Display',
                DisplayId: 'display-1',
                ThumbnailDataUrl: SAMPLE_PNG_DATA_URL,
                RawSourceHandle: { id: 'screen:1:0' },
            },
            {
                Id: 'screen:1:0',
                Name: 'Duplicate Screen Entry',
                ThumbnailDataUrl: SAMPLE_PNG_DATA_URL,
                RawSourceHandle: { id: 'screen:1:0-dup' },
            },
            {
                Id: 'invalid:99',
                Name: 'Bad Kind',
                ThumbnailDataUrl: SAMPLE_PNG_DATA_URL,
                RawSourceHandle: { id: 'invalid:99' },
            },
            {
                Id: 'window:23:0',
                Name: '   ',
                ThumbnailDataUrl: SAMPLE_PNG_DATA_URL,
                RawSourceHandle: { id: 'window:23:0' },
            },
            {
                Id: 'window:24:0',
                Name: `Acme Analytics\nDashboard ${'X'.repeat(140)}`,
                ThumbnailDataUrl: 'javascript:evil()',
                RawSourceHandle: { id: 'window:24:0' },
            },
        ];

        const sanitized = SanitizeDesktopCapturerSources(rawSources);
        expect(sanitized.map((s) => s.Id)).toEqual(['screen:1:0', 'window:24:0', 'window:20:0']);
        expect(sanitized[0]?.Kind).toBe('screen');
        expect(sanitized[0]?.DisplayId).toBe('display-1');
        expect(sanitized[1]?.ThumbnailDataUrl).toBe('');
        expect(sanitized[1]?.Name.length).toBeLessThanOrEqual(120);
        expect(sanitized[1]?.Name.endsWith('…')).toBe(true);
        expect(sanitized[2]?.AppIconDataUrl).toBe(SAMPLE_PNG_DATA_URL);
    });

    it('never silently captures a screen without explicit user picker selection and fails closed on untrusted/tampered choices', async () => {
        const sessionHost = new FakeSessionPermissionsHost();
        const capturerHost = new FakeDesktopCapturerHost();
        const rawScreen = { id: 'screen:1:0', label: 'Primary Monitor' };
        const rawWindow = { id: 'window:55:0', label: 'Contoso Terminal' };
        capturerHost.Sources = [
            {
                Id: 'screen:1:0',
                Name: 'Primary Monitor',
                DisplayId: '1',
                ThumbnailDataUrl: SAMPLE_PNG_DATA_URL,
                RawSourceHandle: rawScreen,
            },
            {
                Id: 'window:55:0',
                Name: 'Contoso Terminal',
                ThumbnailDataUrl: SAMPLE_PNG_DATA_URL,
                RawSourceHandle: rawWindow,
            },
        ];

        const pickerRequests: DesktopDisplayPickerRequestPayload[] = [];
        const manager = new DesktopMediaPermissionsManager({
            Platform: 'darwin',
            AllowedOrigins: ALLOWED_SHELL_ORIGINS,
            SessionPermissionsHost: sessionHost,
            DesktopCapturerHost: capturerHost,
            OnDisplayPickerRequested: (req) => pickerRequests.push(req),
        });
        manager.InstallSessionHandlers();

        // Untrusted origin is rejected immediately with empty grant
        const untrustedGrants: ElectronDisplayMediaGrant[] = [];
        await sessionHost.DisplayMediaRequestHandler?.(
            { Origin: 'https://evil.example', VideoRequested: true, AudioRequested: true },
            (grant) => untrustedGrants.push(grant)
        );
        expect(untrustedGrants).toEqual([{}]);
        expect(pickerRequests).toHaveLength(0);

        // Trusted origin opens picker and waits for explicit user selection (does NOT auto-respond)
        const grantedStreams: ElectronDisplayMediaGrant[] = [];
        await sessionHost.DisplayMediaRequestHandler?.(
            { Origin: 'app://mj-shell', VideoRequested: true, AudioRequested: true },
            (grant) => grantedStreams.push(grant)
        );
        expect(grantedStreams).toHaveLength(0);
        expect(pickerRequests).toHaveLength(1);
        expect(manager.PendingPickerCount).toBe(1);
        expect(pickerRequests[0]?.Sources.map((s) => s.Id)).toEqual(['screen:1:0', 'window:55:0']);

        const reqId = pickerRequests[0]!.RequestId;
        // Tampered sourceId or unknown requestId fails closed with DesktopSecurityError
        expect(() => manager.ResolveDisplaySelection('unknown-req', 'screen:1:0')).toThrow(DesktopSecurityError);
        expect(() => manager.ResolveDisplaySelection(reqId, 'window:999:0')).toThrow(DesktopSecurityError);
        expect(grantedStreams).toHaveLength(0);

        // Explicit selection grants the exact raw source + loopback audio
        expect(manager.ResolveDisplaySelection(reqId, 'window:55:0', true)).toBe(true);
        expect(grantedStreams).toEqual([{ Video: rawWindow, Audio: 'loopback' }]);
        expect(manager.PendingPickerCount).toBe(0);

        // Cancel flow responds with empty grant cleanly
        const cancelledGrants: ElectronDisplayMediaGrant[] = [];
        await sessionHost.DisplayMediaRequestHandler?.(
            { Origin: 'app://mj-shell', VideoRequested: true, AudioRequested: false },
            (grant) => cancelledGrants.push(grant)
        );
        const cancelReqId = pickerRequests[1]!.RequestId;
        expect(manager.CancelDisplaySelection(cancelReqId)).toBe(true);
        expect(cancelledGrants).toEqual([{}]);

        // Dispose cancels any open pending pickers cleanly
        const disposedGrants: ElectronDisplayMediaGrant[] = [];
        await sessionHost.DisplayMediaRequestHandler?.(
            { Origin: 'app://mj-shell', VideoRequested: true, AudioRequested: false },
            (grant) => disposedGrants.push(grant)
        );
        expect(manager.PendingPickerCount).toBe(1);
        manager.Dispose();
        expect(disposedGrants).toEqual([{}]);
        expect(manager.PendingPickerCount).toBe(0);
    });

    it('inspects and prompts macOS TCC media permissions and opens OS privacy preference panes', async () => {
        const sysPrefs = new FakeSystemPreferencesHost();
        sysPrefs.StatusByKind = { microphone: 'not-determined', camera: 'denied', screen: 'restricted' };
        sysPrefs.AskResultByKind = { microphone: true, camera: false };
        const shellExternal = new FakeShellExternalHost();

        const macManager = new DesktopMediaPermissionsManager({
            Platform: 'darwin',
            SystemPreferencesHost: sysPrefs,
            ShellExternalHost: shellExternal,
        });

        expect(macManager.GetAllMediaPermissions()).toEqual({
            Platform: 'darwin',
            Microphone: 'not-determined',
            Camera: 'denied',
            Screen: 'restricted',
        });

        expect(await macManager.AskForMediaAccess('microphone')).toBe(true);
        expect(macManager.GetMediaAccessStatus('microphone')).toBe('granted');
        expect(await macManager.AskForMediaAccess('camera')).toBe(false);
        expect(sysPrefs.AskCalls).toEqual(['microphone', 'camera']);

        expect(await macManager.OpenSystemPreferences('screen')).toBe(true);
        expect(await macManager.OpenSystemPreferences('accessibility')).toBe(true);
        expect(shellExternal.OpenedUrls).toEqual([
            'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture',
            'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility',
        ]);

        expect(ResolveSystemPreferencesUrl('win32', 'microphone')).toBe('ms-settings:privacy-microphone');
        expect(ResolveSystemPreferencesUrl('win32', 'camera')).toBe('ms-settings:privacy-webcam');
        expect(ResolveSystemPreferencesUrl('linux', 'screen')).toBeNull();

        // When macOS Screen Recording TCC is ungranted, desktopCapturer.getSources throws — ListDisplaySources degrades cleanly to []
        const failingCapturer = new FakeDesktopCapturerHost();
        failingCapturer.ShouldThrow = true;
        const failingManager = new DesktopMediaPermissionsManager({
            Platform: 'darwin',
            DesktopCapturerHost: failingCapturer,
        });
        expect(await failingManager.ListDisplaySources()).toEqual([]);
    });

    it('warns with Screen Recording guidance when macOS enumeration fails or returns nothing under a blocked TCC status', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        try {
            const sysPrefs = new FakeSystemPreferencesHost();
            sysPrefs.StatusByKind.screen = 'denied';
            const failingCapturer = new FakeDesktopCapturerHost();
            failingCapturer.ShouldThrow = true;
            const failingManager = new DesktopMediaPermissionsManager({
                Platform: 'darwin',
                DesktopCapturerHost: failingCapturer,
                SystemPreferencesHost: sysPrefs,
            });
            expect(await failingManager.ListDisplaySources()).toEqual([]);
            expect(warn).toHaveBeenCalled();
            expect(warn.mock.calls.map((call) => String(call[0])).join('\n')).toMatch(/Screen Recording/);

            warn.mockClear();
            sysPrefs.StatusByKind.screen = 'not-determined';
            failingCapturer.ShouldThrow = false;
            failingCapturer.Sources = [];
            expect(await failingManager.ListDisplaySources()).toEqual([]);
            expect(warn.mock.calls.map((call) => String(call[0])).join('\n')).toMatch(/Screen Recording/);

            warn.mockClear();
            sysPrefs.StatusByKind.screen = 'granted';
            expect(await failingManager.ListDisplaySources()).toEqual([]);
            expect(warn).not.toHaveBeenCalled();
        } finally {
            warn.mockRestore();
        }
    });

    it('fails closed for opaque/empty-origin subframes instead of falling back to parent webContents.getURL() (P1-1)', async () => {
        let checkFn: Parameters<NonNullable<RawElectronSessionInstance['setPermissionCheckHandler']>>[0] = null;
        let reqFn: Parameters<NonNullable<RawElectronSessionInstance['setPermissionRequestHandler']>>[0] = null;
        let displayFn: Parameters<NonNullable<RawElectronSessionInstance['setDisplayMediaRequestHandler']>>[0] = null;
        const host = CreateElectronSessionPermissionsHost({
            defaultSession: {
                setPermissionCheckHandler: (fn) => {
                    checkFn = fn;
                },
                setPermissionRequestHandler: (fn) => {
                    reqFn = fn;
                },
                setDisplayMediaRequestHandler: (fn) => {
                    displayFn = fn;
                },
            },
        });
        const capturerHost = new FakeDesktopCapturerHost();
        capturerHost.Sources = [
            {
                Id: 'screen:1:0',
                Name: 'Primary Display',
                ThumbnailDataUrl: SAMPLE_PNG_DATA_URL,
                RawSourceHandle: { id: 'screen:1:0' },
            },
        ];
        const pickerRequests: DesktopDisplayPickerRequestPayload[] = [];
        const mgr = new DesktopMediaPermissionsManager({
            Platform: 'darwin',
            SessionPermissionsHost: host,
            DesktopCapturerHost: capturerHost,
            OnDisplayPickerRequested: (req) => pickerRequests.push(req),
        });
        mgr.InstallSessionHandlers();

        const shellWebContents = { getURL: () => 'app://mj-shell/index.html' };
        // Reviewer repro: empty/opaque origin fields must NOT fall back to shellWebContents.getURL()
        expect(checkFn!(shellWebContents, 'media', '', { securityOrigin: '', requestingUrl: '' })).toBe(false);
        expect(checkFn!(shellWebContents, 'media', '', undefined)).toBe(false);
        expect(checkFn!(shellWebContents, 'media', 'app://mj-shell', { isMainFrame: false })).toBe(false);
        expect(checkFn!(shellWebContents, 'media', 'app://mj-shell', { isMainFrame: true })).toBe(true);

        let reqGranted = true;
        reqFn!(shellWebContents, 'media', (g) => {
            reqGranted = g;
        }, { securityOrigin: '', requestingUrl: '' });
        await Promise.resolve();
        expect(reqGranted).toBe(false);

        // Subframe with isMainFrame: false must be denied even if requestingUrl is app://mj-shell
        let subframeGranted = true;
        reqFn!(shellWebContents, 'notifications', (g) => {
            subframeGranted = g;
        }, { requestingUrl: 'app://mj-shell/index.html', isMainFrame: false });
        await Promise.resolve();
        expect(subframeGranted).toBe(false);

        // Trusted top-level main frame succeeds
        let mainFrameGranted = false;
        reqFn!(shellWebContents, 'notifications', (g) => {
            mainFrameGranted = g;
        }, { requestingUrl: 'app://mj-shell/index.html', isMainFrame: true });
        await Promise.resolve();
        expect(mainFrameGranted).toBe(true);

        // setDisplayMediaRequestHandler rejects missing frame, subframes (parent != null), and opaque origins
        const deniedDisplayGrants: Array<{ video?: object; audio?: string }> = [];
        displayFn!({ frame: null, securityOrigin: 'app://mj-shell', videoRequested: true }, (g) => deniedDisplayGrants.push(g));
        displayFn!(
            { frame: { origin: 'app://mj-shell', parent: { id: 'main' } }, videoRequested: true },
            (g) => deniedDisplayGrants.push(g)
        );
        displayFn!(
            { frame: { origin: '', url: 'app://mj-shell/index.html', parent: null }, videoRequested: true },
            (g) => deniedDisplayGrants.push(g)
        );
        expect(deniedDisplayGrants).toEqual([{}, {}, {}]);
        expect(pickerRequests).toHaveLength(0);

        // Top-level trusted frame opens the display picker cleanly
        const topFrame = { origin: 'app://mj-shell', url: 'app://mj-shell/index.html', parent: null as object | null };
        displayFn!({ frame: { ...topFrame, top: undefined }, videoRequested: true, audioRequested: false }, () => {});
        await new Promise((r) => setTimeout(r, 10));
        expect(pickerRequests).toHaveLength(1);
        mgr.Dispose();
    });

    it('emits OnDisplayPickerDismissed on selection, cancellation, timeout, and dispose (P1-4)', async () => {
        const sessionHost = new FakeSessionPermissionsHost();
        const capturerHost = new FakeDesktopCapturerHost();
        capturerHost.Sources = [
            {
                Id: 'screen:1:0',
                Name: 'Primary Monitor',
                ThumbnailDataUrl: SAMPLE_PNG_DATA_URL,
                RawSourceHandle: { id: 'screen:1:0' },
            },
        ];
        const requests: DesktopDisplayPickerRequestPayload[] = [];
        const dismissed: DesktopDisplayPickerDismissedPayload[] = [];
        const mgr = new DesktopMediaPermissionsManager({
            Platform: 'darwin',
            SessionPermissionsHost: sessionHost,
            DesktopCapturerHost: capturerHost,
            PickerTimeoutMs: 25,
            OnDisplayPickerRequested: (req) => requests.push(req),
            OnDisplayPickerDismissed: (evt) => dismissed.push(evt),
        });
        mgr.InstallSessionHandlers();

        // 1. Selected
        await sessionHost.DisplayMediaRequestHandler?.(
            { Origin: 'app://mj-shell', VideoRequested: true, AudioRequested: false },
            () => {}
        );
        mgr.ResolveDisplaySelection(requests[0]!.RequestId, 'screen:1:0', false);
        expect(dismissed[0]).toEqual({ RequestId: requests[0]!.RequestId, Reason: 'selected' });

        // 2. Cancelled
        await sessionHost.DisplayMediaRequestHandler?.(
            { Origin: 'app://mj-shell', VideoRequested: true, AudioRequested: false },
            () => {}
        );
        mgr.CancelDisplaySelection(requests[1]!.RequestId);
        expect(dismissed[1]).toEqual({ RequestId: requests[1]!.RequestId, Reason: 'cancelled' });

        // 3. Timeout
        await sessionHost.DisplayMediaRequestHandler?.(
            { Origin: 'app://mj-shell', VideoRequested: true, AudioRequested: false },
            () => {}
        );
        await new Promise((r) => setTimeout(r, 50));
        expect(dismissed[2]).toEqual({ RequestId: requests[2]!.RequestId, Reason: 'timeout' });

        // 4. Dispose
        await sessionHost.DisplayMediaRequestHandler?.(
            { Origin: 'app://mj-shell', VideoRequested: true, AudioRequested: false },
            () => {}
        );
        mgr.Dispose();
        expect(dismissed[3]).toEqual({ RequestId: requests[3]!.RequestId, Reason: 'disposed' });
    });

    it('excludes all transient companion surface document titles including Quick Summon and Companion for branded shells', () => {
        const brandName = 'More Cheese';
        const excluded = BuildExcludedCaptureWindowTitles(brandName);
        const transientSurfaces = COMPANION_SURFACE_DOCUMENTS.filter(
            (doc) => doc.SurfaceName !== 'widget'
        );
        expect(transientSurfaces.length).toBeGreaterThanOrEqual(6);

        const rawSources: RawDesktopCaptureSource[] = [
            ...transientSurfaces.map((doc, idx) => ({
                Id: `window:${100 + idx}:0`,
                Name: `${brandName} ${doc.TitleSuffix}`,
                ThumbnailDataUrl: SAMPLE_PNG_DATA_URL,
                RawSourceHandle: { id: `window:${100 + idx}:0` },
            })),
            {
                Id: 'window:200:0',
                Name: 'More Cheese — Browser Window',
                ThumbnailDataUrl: SAMPLE_PNG_DATA_URL,
                RawSourceHandle: { id: 'window:200:0' },
            },
        ];

        for (const doc of transientSurfaces) {
            expect(excluded).toContain(`${brandName} ${doc.TitleSuffix}`);
        }

        const sanitized = SanitizeDesktopCapturerSources(rawSources, {
            ExcludedWindowTitles: excluded,
        });
        expect(sanitized.map((s) => s.Id)).toEqual(['window:200:0']);
    });

    it('resolves macOS and Windows OS notification settings deep-link URLs (PR 3)', () => {
        expect(ResolveSystemPreferencesUrl('darwin', 'notifications')).toBe(
            'x-apple.systempreferences:com.apple.Notifications-Settings.extension'
        );
        expect(ResolveSystemPreferencesUrl('win32', 'notifications')).toBe('ms-settings:notifications');
        expect(ResolveSystemPreferencesUrl('linux', 'notifications')).toBeNull();
    });
});
