import { DOCUMENT } from '@angular/common';
import { TestBed } from '@angular/core/testing';
import { SwUpdate, VersionEvent } from '@angular/service-worker';
import type {
    UpdateHostAdapter,
    UpdateStateListener,
    UpdateStateSnapshot,
} from '@memberjunction/interactive-component-types';
import { Subject } from 'rxjs';
import { take, toArray } from 'rxjs/operators';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { UPDATE_HOST_ADAPTER, UPDATE_HOST_ADAPTER_CONFIG } from '../lib/update-host-adapter.tokens';
import { UpdateNotificationService } from '../lib/update-notification.service';

interface MockSwUpdate {
    isEnabled: boolean;
    versionUpdates: Subject<VersionEvent>;
    checkForUpdate: ReturnType<typeof vi.fn>;
    activateUpdate: ReturnType<typeof vi.fn>;
}

function createMockSw(isEnabled = true): MockSwUpdate {
    return {
        isEnabled,
        versionUpdates: new Subject<VersionEvent>(),
        checkForUpdate: vi.fn().mockResolvedValue(true),
        activateUpdate: vi.fn().mockResolvedValue(true),
    };
}

interface MockWindow {
    location: { reload: ReturnType<typeof vi.fn> };
    navigator: { onLine: boolean };
    __mjUpdateNotificationService__?: UpdateNotificationService;
}

function createDocWithWindow(reloadSpy: ReturnType<typeof vi.fn>): {
    doc: Document;
    setHidden: (hidden: boolean) => void;
    mockWindow: MockWindow;
} {
    const doc = document.implementation.createHTMLDocument('svc-doc');
    let hidden = false;
    Object.defineProperty(doc, 'hidden', {
        get: () => hidden,
        configurable: true,
    });
    const mockWindow: MockWindow = {
        location: { reload: reloadSpy },
        navigator: { onLine: true },
    };
    Object.defineProperty(doc, 'defaultView', {
        value: mockWindow,
        configurable: true,
    });
    return {
        doc,
        setHidden: (value: boolean) => {
            hidden = value;
        },
        mockWindow,
    };
}

function versionReady(): VersionEvent {
    return {
        type: 'VERSION_READY',
        currentVersion: { hash: 'old', appData: { version: '6.3.0' } },
        latestVersion: { hash: 'new', appData: { version: '6.3.1' } },
    };
}

function setupDefaultService(swEnabled = true, currentVersion = '6.3.0'): {
    service: UpdateNotificationService;
    sw: MockSwUpdate;
    reloadSpy: ReturnType<typeof vi.fn>;
    docHandle: ReturnType<typeof createDocWithWindow>;
} {
    const sw = createMockSw(swEnabled);
    const reloadSpy = vi.fn();
    const docHandle = createDocWithWindow(reloadSpy);

    TestBed.configureTestingModule({
        providers: [
            UpdateNotificationService,
            { provide: SwUpdate, useValue: sw },
            { provide: DOCUMENT, useValue: docHandle.doc },
            {
                provide: UPDATE_HOST_ADAPTER_CONFIG,
                useValue: { currentVersion, reloadHandler: reloadSpy },
            },
        ],
    });

    const service = TestBed.inject(UpdateNotificationService);
    return { service, sw, reloadSpy, docHandle };
}

function createCustomAdapter(platform: 'desktop' | 'mobile', currentVersion = '6.3.0'): {
    adapter: UpdateHostAdapter;
    emit: (snapshot: UpdateStateSnapshot) => void;
    applySpy: ReturnType<typeof vi.fn>;
    checkSpy: ReturnType<typeof vi.fn>;
    unsubscribeSpy: ReturnType<typeof vi.fn>;
} {
    const listeners = new Set<UpdateStateListener>();
    const unsubscribeSpy = vi.fn();
    const applySpy = vi.fn().mockResolvedValue(undefined);
    let latest: UpdateStateSnapshot = { status: 'idle', currentVersion, platform };
    const checkSpy = vi.fn().mockImplementation(async () => latest);

    const adapter: UpdateHostAdapter = {
        platform,
        checkForUpdates: checkSpy,
        applyUpdate: applySpy,
        subscribe: (listener) => {
            listeners.add(listener);
            return () => {
                listeners.delete(listener);
                unsubscribeSpy();
            };
        },
    };

    return {
        adapter,
        emit: (snapshot: UpdateStateSnapshot) => {
            latest = snapshot;
            for (const listener of Array.from(listeners)) {
                listener(snapshot);
            }
        },
        applySpy,
        checkSpy,
        unsubscribeSpy,
    };
}

describe('UpdateNotificationService', () => {
    afterEach(() => {
        TestBed.resetTestingModule();
        vi.restoreAllMocks();
    });

    it('starts idle with updateAvailable = false and attaches debug handle to injected DOCUMENT.defaultView', () => {
        const { service, docHandle } = setupDefaultService(true);
        expect(service.IsUpdateAvailable).toBe(false);
        expect(service.isUpdateAvailable).toBe(false);
        expect(service.LastVersionEvent).toBeNull();
        expect(service.lastVersionEvent).toBeNull();
        expect(service.CurrentUpdateState.status).toBe('idle');
        expect(service.AdapterPlatform).toBe('web');
        expect(docHandle.mockWindow.__mjUpdateNotificationService__).toBe(service);
    });

    it('flips UpdateAvailable$ and UpdateState$ on VERSION_READY and ignores VERSION_DETECTED', () => {
        const { service, sw } = setupDefaultService(true);

        sw.versionUpdates.next({ type: 'VERSION_DETECTED', version: { hash: 'x' } });
        expect(service.IsUpdateAvailable).toBe(false);
        expect(service.CurrentUpdateState.status).toBe('downloading');

        sw.versionUpdates.next(versionReady());
        expect(service.IsUpdateAvailable).toBe(true);
        expect(service.isUpdateAvailable).toBe(true);
        expect(service.CurrentUpdateState.status).toBe('ready-to-apply');
        expect(service.CurrentUpdateState.targetVersion).toBe('6.3.1');
        expect(service.LastVersionEvent?.type).toBe('VERSION_READY');
    });

    it('does not subscribe to SwUpdate when disabled and CheckForUpdate returns false', async () => {
        const { service, sw } = setupDefaultService(false);
        sw.versionUpdates.next(versionReady());
        expect(service.IsUpdateAvailable).toBe(false);
        expect(service.IsServiceWorkerEnabled).toBe(false);
        expect(service.isServiceWorkerEnabled).toBe(false);

        const result = await service.CheckForUpdate();
        expect(result).toBe(false);
        expect(sw.checkForUpdate).not.toHaveBeenCalled();
    });

    it('emits update state changes through UpdateAvailable$ and deprecated updateAvailable$', async () => {
        const { service, sw } = setupDefaultService(true);
        const collected = service.updateAvailable$.pipe(take(3), toArray()).toPromise();
        sw.versionUpdates.next(versionReady());
        service.dismissForSession();
        expect(await collected).toEqual([false, true, false]);
    });

    it('ApplyUpdate clears availability and invokes adapter reload seam', async () => {
        const { service, sw, reloadSpy } = setupDefaultService(true);
        sw.versionUpdates.next(versionReady());
        await service.ApplyUpdate();
        expect(service.IsUpdateAvailable).toBe(false);
        expect(sw.activateUpdate).toHaveBeenCalledTimes(1);
        expect(reloadSpy).toHaveBeenCalledTimes(1);
    });

    it('DismissForSession hides ready-to-apply strictly in memory without reloading or touching localStorage', () => {
        const localSetSpy = vi.spyOn(Storage.prototype, 'setItem');
        const { service, sw, reloadSpy } = setupDefaultService(true);
        sw.versionUpdates.next(versionReady());
        service.DismissForSession();

        expect(service.IsUpdateAvailable).toBe(false);
        expect(service.IsSessionDismissed).toBe(true);
        expect(reloadSpy).toHaveBeenCalledTimes(0);
        expect(localSetSpy).not.toHaveBeenCalled();
    });

    it('CheckForUpdate delegates to adapter and swallows errors cleanly', async () => {
        const { service, sw } = setupDefaultService(true);
        expect(await service.checkForUpdate()).toBe(true);
        expect(sw.checkForUpdate).toHaveBeenCalledTimes(1);

        sw.checkForUpdate.mockRejectedValueOnce(new Error('boom'));
        expect(await service.CheckForUpdate()).toBe(false);
        expect(service.CurrentUpdateState.status).toBe('idle');
        expect(service.CurrentUpdateState.error?.code).toBe('check-failed');
    });

    it('delegates to a custom Electron/Mobile UPDATE_HOST_ADAPTER and enforces non-dismissible store-upgrade-required', async () => {
        const custom = createCustomAdapter('desktop', '6.3.0');
        const reloadSpy = vi.fn();
        const docHandle = createDocWithWindow(reloadSpy);

        TestBed.configureTestingModule({
            providers: [
                UpdateNotificationService,
                { provide: UPDATE_HOST_ADAPTER, useValue: custom.adapter },
                { provide: DOCUMENT, useValue: docHandle.doc },
            ],
        });

        const service = TestBed.inject(UpdateNotificationService);
        expect(service.AdapterPlatform).toBe('desktop');

        // Optional ready-to-apply can be dismissed for session
        custom.emit({
            status: 'ready-to-apply',
            currentVersion: '6.3.0',
            targetVersion: '6.3.1',
            downloadProgress: 100,
            platform: 'desktop',
        });
        expect(service.IsUpdateAvailable).toBe(true);
        service.DismissForSession();
        expect(service.IsUpdateAvailable).toBe(false);

        // Mandatory store-upgrade-required overrides dismissal and cannot be dismissed
        custom.emit({
            status: 'store-upgrade-required',
            currentVersion: '6.3.0',
            minSupportedClientVersion: '6.4.0',
            releaseNotesUrl: 'https://releases.memberjunction.org/v6.4.0',
            platform: 'desktop',
        });
        expect(service.IsStoreUpgradeRequired).toBe(true);
        expect(service.IsUpdateAvailable).toBe(true);
        service.DismissForSession();
        expect(service.IsUpdateAvailable).toBe(true);
        expect(service.IsSessionDismissed).toBe(false);

        // ApplyUpdate on store-upgrade-required delegates to adapter while keeping banner visible
        await service.ApplyUpdate();
        expect(custom.applySpy).toHaveBeenCalledTimes(1);
        expect(service.IsUpdateAvailable).toBe(true);

        // Trigger visibilitychange on injected DOCUMENT -> triggers CheckForUpdate
        docHandle.setHidden(false);
        docHandle.doc.dispatchEvent(new Event('visibilitychange'));
        expect(custom.checkSpy).toHaveBeenCalledTimes(1);

        service.ngOnDestroy();
        expect(custom.unsubscribeSpy).toHaveBeenCalledTimes(1);
    });

    it('ngOnDestroy stops further emissions and removes debug handle from injected window', () => {
        const { service, sw, docHandle } = setupDefaultService(true);
        service.ngOnDestroy();
        sw.versionUpdates.next(versionReady());
        expect(service.IsUpdateAvailable).toBe(false);
        expect(docHandle.mockWindow.__mjUpdateNotificationService__).toBeUndefined();
    });

    it('immediately enters store-upgrade-required on construction when currentVersion < minSupportedClientVersion', () => {
        const sw = createMockSw(true);
        const reloadSpy = vi.fn();
        const docHandle = createDocWithWindow(reloadSpy);

        TestBed.configureTestingModule({
            providers: [
                UpdateNotificationService,
                { provide: SwUpdate, useValue: sw },
                { provide: DOCUMENT, useValue: docHandle.doc },
                {
                    provide: UPDATE_HOST_ADAPTER_CONFIG,
                    useValue: {
                        currentVersion: '6.3.0-edge.2',
                        minSupportedClientVersion: '6.4.0',
                        releaseNotesUrl: 'https://releases.memberjunction.org/v6.4.0',
                        reloadHandler: reloadSpy,
                    },
                },
            ],
        });

        const service = TestBed.inject(UpdateNotificationService);
        expect(service.CurrentUpdateState.status).toBe('store-upgrade-required');
        expect(service.IsStoreUpgradeRequired).toBe(true);
        expect(service.IsUpdateAvailable).toBe(true);
    });

    it('preserves synchronous snapshot replay from a custom adapter subscribe() without clobbering with idle', () => {
        const replayedSnapshot: UpdateStateSnapshot = {
            status: 'ready-to-apply',
            currentVersion: '6.3.0',
            targetVersion: '6.4.0',
            downloadProgress: 100,
            platform: 'desktop',
        };
        const replayAdapter: UpdateHostAdapter = {
            platform: 'desktop',
            checkForUpdates: vi.fn().mockResolvedValue(replayedSnapshot),
            applyUpdate: vi.fn().mockResolvedValue(undefined),
            subscribe: (listener: UpdateStateListener) => {
                listener(replayedSnapshot);
                return () => undefined;
            },
        };
        const docHandle = createDocWithWindow(vi.fn());

        TestBed.configureTestingModule({
            providers: [
                UpdateNotificationService,
                { provide: UPDATE_HOST_ADAPTER, useValue: replayAdapter },
                { provide: DOCUMENT, useValue: docHandle.doc },
            ],
        });

        const service = TestBed.inject(UpdateNotificationService);
        expect(service.CurrentUpdateState.status).toBe('ready-to-apply');
        expect(service.CurrentUpdateState.targetVersion).toBe('6.4.0');
        expect(service.IsUpdateAvailable).toBe(true);
    });

    it('keeps UpdateAvailable$ true for retry when adapter.applyUpdate() rejects, then clears on retry success', async () => {
        const custom = createCustomAdapter('desktop', '6.3.0');
        custom.applySpy.mockRejectedValueOnce(new Error('Reload blocked'));
        const docHandle = createDocWithWindow(vi.fn());

        TestBed.configureTestingModule({
            providers: [
                UpdateNotificationService,
                { provide: UPDATE_HOST_ADAPTER, useValue: custom.adapter },
                { provide: DOCUMENT, useValue: docHandle.doc },
            ],
        });

        const service = TestBed.inject(UpdateNotificationService);
        custom.emit({
            status: 'ready-to-apply',
            currentVersion: '6.3.0',
            targetVersion: '6.3.1',
            downloadProgress: 100,
            platform: 'desktop',
        });
        expect(service.IsUpdateAvailable).toBe(true);

        // First attempt rejects -> toast must remain visible so user can retry
        await service.ApplyUpdate();
        expect(custom.applySpy).toHaveBeenCalledTimes(1);
        expect(service.IsUpdateAvailable).toBe(true);

        // Retry succeeds -> toast clears
        await service.ApplyUpdate();
        expect(custom.applySpy).toHaveBeenCalledTimes(2);
        expect(service.IsUpdateAvailable).toBe(false);
    });
});
