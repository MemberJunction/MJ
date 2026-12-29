import { DOCUMENT } from '@angular/common';
import { Injector, Provider } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { SwUpdate, UnrecoverableStateEvent, VersionEvent } from '@angular/service-worker';
import {
    IsUpdateHostAdapter,
    IsUpdateStateSnapshot,
    UpdateStateSnapshot,
} from '@memberjunction/interactive-component-types';
import { Subject } from 'rxjs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SHELL_WINDOW_HOST_ADAPTER, ShellWindowHostAdapter } from '../lib/shell-host-adapters';
import {
    CompareSemVer,
    IsVersionBelowMinimum,
    ParseSemVer,
    SwUpdateHostAdapter,
} from '../lib/sw-update-host-adapter';
import { UPDATE_HOST_ADAPTER_CONFIG, UpdateHostAdapterConfig } from '../lib/update-host-adapter.config';

interface MockSwUpdateHandle {
    isEnabled: boolean;
    versionUpdates: Subject<VersionEvent>;
    unrecoverable: Subject<UnrecoverableStateEvent>;
    checkForUpdate: ReturnType<typeof vi.fn>;
    activateUpdate: ReturnType<typeof vi.fn>;
}

function createMockSw(isEnabled = true): MockSwUpdateHandle {
    return {
        isEnabled,
        versionUpdates: new Subject<VersionEvent>(),
        unrecoverable: new Subject<UnrecoverableStateEvent>(),
        checkForUpdate: vi.fn().mockResolvedValue(false),
        activateUpdate: vi.fn().mockResolvedValue(true),
    };
}

function createIsolatedDocument(onReload: () => void, online = true): Document {
    const doc = document.implementation.createHTMLDocument('window-doc');
    const mockView = {
        location: { reload: onReload, href: 'https://explorer.memberjunction.org/' },
        navigator: { onLine: online },
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        focus: vi.fn(),
    };
    Object.defineProperty(doc, 'defaultView', {
        value: mockView,
        configurable: true,
    });
    return doc;
}

function setupAdapter(options: {
    swEnabled?: boolean;
    config?: UpdateHostAdapterConfig;
    doc?: Document;
    windowHost?: ShellWindowHostAdapter;
} = {}): {
    adapter: SwUpdateHostAdapter;
    sw: MockSwUpdateHandle;
    reloadSpy: ReturnType<typeof vi.fn>;
} {
    const sw = createMockSw(options.swEnabled ?? true);
    const reloadSpy = vi.fn();
    const doc = options.doc ?? createIsolatedDocument(reloadSpy);

    const providers: Provider[] = [
        SwUpdateHostAdapter,
        { provide: SwUpdate, useValue: sw },
        { provide: DOCUMENT, useValue: doc },
    ];
    if (options.config) {
        providers.push({ provide: UPDATE_HOST_ADAPTER_CONFIG, useValue: options.config });
    }
    if (options.windowHost) {
        providers.push({ provide: SHELL_WINDOW_HOST_ADAPTER, useValue: options.windowHost });
    }

    TestBed.configureTestingModule({ providers });
    const adapter = TestBed.inject(SwUpdateHostAdapter);
    return { adapter, sw, reloadSpy };
}

describe('SwUpdateHostAdapter', () => {
    afterEach(() => {
        TestBed.resetTestingModule();
        vi.restoreAllMocks();
    });

    it('implements UpdateHostAdapter with platform = "web" and valid initial snapshot', () => {
        const { adapter } = setupAdapter({
            config: { currentVersion: '6.3.0-edge.2', releaseNotesUrl: 'https://releases.memberjunction.org' },
        });
        expect(IsUpdateHostAdapter(adapter)).toBe(true);
        expect(adapter.platform).toBe('web');
        expect(IsUpdateStateSnapshot(adapter.CurrentSnapshot)).toBe(true);
        expect(adapter.CurrentSnapshot.status).toBe('idle');
        expect(adapter.CurrentSnapshot.currentVersion).toBe('6.3.0-edge.2');
    });

    it('publishes validated transitions from idle -> checking -> downloading -> ready-to-apply', () => {
        const { adapter, sw } = setupAdapter({ config: { currentVersion: '6.3.0' } });
        const emitted: UpdateStateSnapshot[] = [];
        const unsubscribe = adapter.subscribe((snap) => emitted.push(snap));

        sw.versionUpdates.next({
            type: 'VERSION_DETECTED',
            version: { hash: 'abc123', appData: { version: '6.3.1' } },
        });
        sw.versionUpdates.next({
            type: 'VERSION_READY',
            currentVersion: { hash: 'old', appData: { version: '6.3.0' } },
            latestVersion: { hash: 'abc123', appData: { version: '6.3.1' } },
        });

        expect(emitted.map((s) => s.status)).toEqual(['checking', 'downloading', 'ready-to-apply']);
        expect(emitted[1].downloadProgress).toBe(0);
        expect(emitted[2].downloadProgress).toBe(100);
        expect(emitted[2].targetVersion).toBe('6.3.1');
        expect(adapter.LastVersionEvent?.type).toBe('VERSION_READY');

        // Idempotent unsubscribe
        unsubscribe();
        unsubscribe();
        sw.versionUpdates.next({ type: 'NO_NEW_VERSION_DETECTED', version: { hash: 'abc123' } });
        expect(emitted).toHaveLength(3);
    });

    it('coalesces concurrent checkForUpdates() calls via singleflight', async () => {
        const { adapter, sw } = setupAdapter({ config: { currentVersion: '6.3.0' } });
        let resolveCheck!: (value: boolean) => void;
        sw.checkForUpdate.mockImplementationOnce(
            () =>
                new Promise<boolean>((resolve) => {
                    resolveCheck = resolve;
                })
        );

        const p1 = adapter.checkForUpdates();
        const p2 = adapter.checkForUpdates();
        const p3 = adapter.checkForUpdates();

        expect(sw.checkForUpdate).toHaveBeenCalledTimes(1);

        resolveCheck(false);
        const [r1, r2, r3] = await Promise.all([p1, p2, p3]);
        expect(r1).toBe(r2);
        expect(r2).toBe(r3);
        expect(r1.status).toBe('idle');

        // Subsequent check after settlement starts a fresh call
        sw.checkForUpdate.mockResolvedValueOnce(false);
        await adapter.checkForUpdates();
        expect(sw.checkForUpdate).toHaveBeenCalledTimes(2);
    });

    it('recovers cleanly to idle with structured UpdateErrorDescriptor on network or check failures', async () => {
        const offlineDoc = createIsolatedDocument(vi.fn(), false);
        const { adapter, sw } = setupAdapter({
            doc: offlineDoc,
            config: { currentVersion: '6.3.0' },
        });
        sw.checkForUpdate.mockRejectedValueOnce(new Error('Failed to fetch manifest'));

        const result = await adapter.checkForUpdates();
        expect(result.status).toBe('idle');
        expect(result.error).toBeDefined();
        expect(result.error?.code).toBe('network-offline');
        expect(result.error?.recoverable).toBe(true);
        expect(result.error?.timestamp).toBeTruthy();
        expect(IsUpdateStateSnapshot(result)).toBe(true);

        // Installation failure event also recovers cleanly to idle
        sw.versionUpdates.next({
            type: 'VERSION_DETECTED',
            version: { hash: 'bad' },
        });
        sw.versionUpdates.next({
            type: 'VERSION_INSTALLATION_FAILED',
            version: { hash: 'bad' },
            error: 'Hash mismatch on chunk-123.js',
        });
        expect(adapter.CurrentSnapshot.status).toBe('idle');
        expect(adapter.CurrentSnapshot.error?.code).toBe('download-failed');
        expect(adapter.CurrentSnapshot.error?.message).toContain('Hash mismatch');

        // Unrecoverable SW event transitions to idle with non-recoverable error descriptor
        sw.unrecoverable.next({ type: 'UNRECOVERABLE_STATE', reason: 'Cache corrupted' });
        expect(adapter.CurrentSnapshot.status).toBe('idle');
        expect(adapter.CurrentSnapshot.error?.code).toBe('apply-failed');
        expect(adapter.CurrentSnapshot.error?.recoverable).toBe(false);
    });

    it('enforces deterministic SemVer policy and enters store-upgrade-required when current < minSupported', async () => {
        expect(ParseSemVer('v6.3.0-edge.2+build99')).toEqual({
            Major: 6,
            Minor: 3,
            Patch: 0,
            Prerelease: ['edge', 2],
        });
        expect(CompareSemVer('6.3.0-edge.2', '6.3.0-edge.10')).toBe(-1);
        expect(CompareSemVer('6.3.0-edge.2', '6.3.0')).toBe(-1);
        expect(CompareSemVer('6.4.0', '6.3.9')).toBe(1);
        expect(CompareSemVer('6.4.0', '6.4.0')).toBe(0);
        expect(CompareSemVer('invalid', '6.4.0')).toBeNull();
        expect(IsVersionBelowMinimum('6.3.0-edge.2', '6.4.0')).toBe(true);
        expect(IsVersionBelowMinimum('6.4.0', '6.4.0')).toBe(false);

        const { adapter, sw, reloadSpy } = setupAdapter({
            config: {
                currentVersion: '6.3.0-edge.2',
                minSupportedClientVersion: '6.4.0',
                releaseNotesUrl: 'https://releases.memberjunction.org/v6.4.0',
            },
        });

        // CR-1: Immediately starts in store-upgrade-required at construction time
        expect(adapter.CurrentSnapshot.status).toBe('store-upgrade-required');
        expect(adapter.CurrentSnapshot.minSupportedClientVersion).toBe('6.4.0');

        const emitted: UpdateStateSnapshot[] = [];
        adapter.subscribe((snap) => emitted.push(snap));

        const snapshot = await adapter.checkForUpdates();
        expect(snapshot.status).toBe('store-upgrade-required');
        expect(snapshot.minSupportedClientVersion).toBe('6.4.0');
        expect(sw.checkForUpdate).not.toHaveBeenCalled();
        expect(emitted).toHaveLength(0);

        // OTA VERSION_READY cannot override store-upgrade-required
        sw.versionUpdates.next({
            type: 'VERSION_READY',
            currentVersion: { hash: 'old' },
            latestVersion: { hash: 'new', appData: { version: '6.4.0' } },
        });
        expect(adapter.CurrentSnapshot.status).toBe('store-upgrade-required');

        // applyUpdate refuses OTA activation when store-upgrade-required
        await expect(adapter.applyUpdate()).rejects.toThrow('store-upgrade-required');
        expect(reloadSpy).not.toHaveBeenCalled();
    });

    it('activates staged update and reloads through injectable seam & isolated DOCUMENT instances', async () => {
        const customReload = vi.fn();
        const { adapter, sw } = setupAdapter({
            config: { currentVersion: '6.3.0', reloadHandler: customReload },
        });

        sw.versionUpdates.next({
            type: 'VERSION_READY',
            currentVersion: { hash: 'old' },
            latestVersion: { hash: 'new', appData: { version: '6.3.1' } },
        });
        await adapter.applyUpdate();
        expect(sw.activateUpdate).toHaveBeenCalledTimes(1);
        expect(customReload).toHaveBeenCalledTimes(1);
        expect(adapter.CurrentSnapshot.status).toBe('idle');
        expect(adapter.CurrentSnapshot.currentVersion).toBe('6.3.1');

        // Multi-window DOCUMENT isolation: two independent child injectors reload only their own window
        const reloadWindowA = vi.fn();
        const reloadWindowB = vi.fn();
        const docA = createIsolatedDocument(reloadWindowA);
        const docB = createIsolatedDocument(reloadWindowB);

        const injectorA = Injector.create({
            providers: [
                { provide: SwUpdateHostAdapter, useClass: SwUpdateHostAdapter },
                { provide: SwUpdate, useValue: createMockSw(true) },
                { provide: DOCUMENT, useValue: docA },
            ],
        });
        const injectorB = Injector.create({
            providers: [
                { provide: SwUpdateHostAdapter, useClass: SwUpdateHostAdapter },
                { provide: SwUpdate, useValue: createMockSw(true) },
                { provide: DOCUMENT, useValue: docB },
            ],
        });

        await injectorA.get(SwUpdateHostAdapter).applyUpdate();
        expect(reloadWindowA).toHaveBeenCalledTimes(1);
        expect(reloadWindowB).not.toHaveBeenCalled();

        await injectorB.get(SwUpdateHostAdapter).applyUpdate();
        expect(reloadWindowB).toHaveBeenCalledTimes(1);
    });
});
