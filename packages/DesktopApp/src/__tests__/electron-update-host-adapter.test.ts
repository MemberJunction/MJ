import { describe, expect, it } from 'vitest';
import { IsUpdateHostAdapter } from '@memberjunction/interactive-component-types';
import {
    CompareDesktopSemVer,
    ElectronUpdateHostAdapter,
    IsDesktopVersionBelowMinimum,
    type DesktopWorkspaceSnapshot,
} from '../adapters/electron-update-host-adapter.js';
import { InMemoryDesktopStateStore } from '../contracts/electron-host.js';
import { FakeAutoUpdaterHost, FakeElectronAppHost } from './test-fakes.js';

describe('ElectronUpdateHostAdapter (P18 background staging + quitAndInstall + workspace restore)', () => {
    it('satisfies UpdateHostAdapter and transitions cleanly through background staging to "Update ready · Restart"', async () => {
        const autoUpdater = new FakeAutoUpdaterHost();
        autoUpdater.NextCheckResult = {
            UpdateAvailable: true,
            Version: '6.4.0',
            ReleaseNotesUrl: 'https://releases.memberjunction.org/desktop/6.4.0',
        };
        const appHost = new FakeElectronAppHost('darwin', '6.3.0-edge.2');
        const stateStore = new InMemoryDesktopStateStore();
        const observedStatuses: string[] = [];

        let currentWorkspace: DesktopWorkspaceSnapshot = {
            Version: 1,
            CapturedAt: '2026-11-29T12:00:00Z',
            ActiveRoute: 'chat',
            ActiveChatConversationId: 'conv-q4-ops',
            ActiveDashboardId: 'dash-exec-1',
            OpenWindows: [
                {
                    WindowId: 'main',
                    Kind: 'main',
                    Route: 'chat',
                    ChatConversationId: 'conv-q4-ops',
                    Bounds: { X: 100, Y: 80, Width: 1280, Height: 820 },
                },
                {
                    WindowId: 'dashboard:dash-exec-1',
                    Kind: 'dashboard',
                    Route: 'dashboards',
                    DashboardId: 'dash-exec-1',
                    Bounds: { X: 1960, Y: 40, Width: 1040, Height: 740, DisplayId: 'display-2' },
                },
            ],
        };

        let restoredWorkspace: DesktopWorkspaceSnapshot | null = null;
        const adapter = new ElectronUpdateHostAdapter({
            AutoUpdater: autoUpdater,
            AppHost: appHost,
            StateStore: stateStore,
            WorkspaceStateProvider: {
                CaptureWorkspaceSnapshot: () => currentWorkspace,
                RestoreWorkspaceSnapshot: (snap) => {
                    restoredWorkspace = snap;
                },
            },
            ProgressThrottleMs: 0,
        });

        expect(IsUpdateHostAdapter(adapter)).toBe(true);
        expect(IsUpdateHostAdapter(adapter.ToUpdateHostAdapter())).toBe(true);

        const unsub = adapter.Subscribe((snap) => observedStatuses.push(snap.status));
        const finalCheck = await adapter.CheckForUpdates();

        expect(finalCheck.status).toBe('ready-to-apply');
        expect(finalCheck.targetVersion).toBe('6.4.0');
        expect(finalCheck.downloadProgress).toBe(100);
        expect(observedStatuses).toContain('checking');
        expect(observedStatuses).toContain('downloading');
        expect(observedStatuses).toContain('ready-to-apply');

        const pill = adapter.GetTitlebarPillState();
        expect(pill.Visible).toBe(true);
        expect(pill.Kind).toBe('ready-to-apply');
        expect(pill.Label).toBe('Update ready · Restart');

        // One-click restart snapshots open windows/Chat/Dashboard and calls QuitAndInstall
        await adapter.ApplyUpdate();
        expect(autoUpdater.QuitAndInstallCalls).toEqual([{ IsSilent: false, IsForceRunAfter: true }]);

        // Simulate relaunched Electron instance restoring the persisted workspace snapshot once
        const relaunchedAdapter = new ElectronUpdateHostAdapter({
            AutoUpdater: new FakeAutoUpdaterHost(),
            AppHost: new FakeElectronAppHost('darwin', '6.4.0'),
            StateStore: stateStore,
            WorkspaceStateProvider: {
                CaptureWorkspaceSnapshot: () => currentWorkspace,
                RestoreWorkspaceSnapshot: (snap) => {
                    restoredWorkspace = snap;
                },
            },
        });
        const loaded = await relaunchedAdapter.RestorePendingWorkspaceSnapshot();
        expect(loaded?.ActiveChatConversationId).toBe('conv-q4-ops');
        expect(loaded?.OpenWindows).toHaveLength(2);
        expect(restoredWorkspace?.ActiveDashboardId).toBe('dash-exec-1');

        // One-shot restore: subsequent boots return null
        expect(await relaunchedAdapter.RestorePendingWorkspaceSnapshot()).toBeNull();

        unsub();
        unsub();
        adapter.Dispose();
    });

    it('coalesces concurrent CheckForUpdates calls (singleflight)', async () => {
        const autoUpdater = new FakeAutoUpdaterHost();
        autoUpdater.NextCheckResult = { UpdateAvailable: false };
        const adapter = new ElectronUpdateHostAdapter({
            AutoUpdater: autoUpdater,
            CurrentVersion: '6.3.0-edge.2',
        });

        const [a, b, c] = await Promise.all([
            adapter.CheckForUpdates(),
            adapter.CheckForUpdates(),
            adapter.CheckForUpdates(),
        ]);
        expect(autoUpdater.CheckCalls).toBe(1);
        expect(a.status).toBe('idle');
        expect(b).toEqual(a);
        expect(c).toEqual(a);
    });

    it('enforces minSupportedClientVersion SemVer gate and blocks background OTA apply', async () => {
        expect(CompareDesktopSemVer('6.3.0-edge.2', '6.3.0')).toBe(-1);
        expect(IsDesktopVersionBelowMinimum('6.3.0-edge.2', '6.4.0')).toBe(true);
        expect(IsDesktopVersionBelowMinimum('6.4.0', '6.4.0')).toBe(false);

        const autoUpdater = new FakeAutoUpdaterHost();
        const adapter = new ElectronUpdateHostAdapter({
            AutoUpdater: autoUpdater,
            CurrentVersion: '6.2.9',
            MinSupportedClientVersion: '6.3.0',
            ReleaseNotesUrl: 'https://releases.memberjunction.org/desktop',
        });

        expect(adapter.CurrentSnapshot.status).toBe('store-upgrade-required');
        const pill = adapter.GetTitlebarPillState();
        expect(pill.Kind).toBe('store-upgrade-required');
        expect(pill.ReleaseNotesUrl).toBe('https://releases.memberjunction.org/desktop');

        await expect(adapter.ApplyUpdate()).rejects.toThrow(/store-upgrade-required/);
        expect(autoUpdater.QuitAndInstallCalls).toHaveLength(0);
    });

    it('recovers cleanly to idle with structured UpdateErrorDescriptor on network/signature errors', async () => {
        const autoUpdater = new FakeAutoUpdaterHost();
        autoUpdater.CheckError = new Error('net::ERR_INTERNET_DISCONNECTED offline');
        const adapter = new ElectronUpdateHostAdapter({
            AutoUpdater: autoUpdater,
            CurrentVersion: '6.3.0',
        });

        const res = await adapter.CheckForUpdates();
        expect(res.status).toBe('idle');
        expect(res.error?.code).toBe('network-offline');
        expect(res.error?.recoverable).toBe(true);

        autoUpdater.Emit('error', { ErrorMessage: 'Code signature verification failed' });
        expect(adapter.CurrentSnapshot.status).toBe('idle');
        expect(adapter.CurrentSnapshot.error?.code).toBe('signature-invalid');
    });

    it('stages and applies an autoUpdater release >= minSupportedClientVersion when ResolvePolicy enforces a hard update (P1-1)', async () => {
        const autoUpdater = new FakeAutoUpdaterHost();
        autoUpdater.NextCheckResult = {
            UpdateAvailable: true,
            Version: '6.5.0',
            ReleaseNotesUrl: 'https://releases.acme-assoc.org/desktop/6.5.0',
        };
        const adapter = new ElectronUpdateHostAdapter({
            AutoUpdater: autoUpdater,
            CurrentVersion: '6.3.0',
            ResolvePolicy: async () => ({
                MinSupportedClientVersion: '6.5.0',
                ReleaseNotesUrl: 'https://releases.acme-assoc.org/desktop/6.5.0',
            }),
        });

        const snap = await adapter.CheckForUpdates();
        expect(autoUpdater.CheckCalls).toBe(1);
        expect(snap.status).toBe('ready-to-apply');
        expect(snap.targetVersion).toBe('6.5.0');

        await adapter.ApplyUpdate();
        expect(autoUpdater.QuitAndInstallCalls).toHaveLength(1);
    });

    it('falls back to store-upgrade-required when autoUpdater feed version is still below minSupportedClientVersion and recovers on retry (P1-1)', async () => {
        const autoUpdater = new FakeAutoUpdaterHost();
        autoUpdater.NextCheckResult = {
            UpdateAvailable: true,
            Version: '6.4.0',
        };
        const adapter = new ElectronUpdateHostAdapter({
            AutoUpdater: autoUpdater,
            CurrentVersion: '6.3.0',
            ResolvePolicy: async () => ({
                MinSupportedClientVersion: '6.5.0',
            }),
        });

        // Feed only has 6.4.0 (< 6.5.0) -> must fall back to store-upgrade-required without downloading
        const blocked = await adapter.CheckForUpdates();
        expect(autoUpdater.CheckCalls).toBe(1);
        expect(autoUpdater.DownloadCalls).toBe(0);
        expect(blocked.status).toBe('store-upgrade-required');

        // Feed later publishes 6.5.1 (>= 6.5.0) -> retry transitions store-upgrade-required -> ready-to-apply
        autoUpdater.NextCheckResult = {
            UpdateAvailable: true,
            Version: '6.5.1',
        };
        const recovered = await adapter.CheckForUpdates();
        expect(autoUpdater.CheckCalls).toBe(2);
        expect(autoUpdater.DownloadCalls).toBe(1);
        expect(recovered.status).toBe('ready-to-apply');
        expect(recovered.targetVersion).toBe('6.5.1');

        await adapter.ApplyUpdate();
        expect(autoUpdater.QuitAndInstallCalls).toHaveLength(1);
    });
});
