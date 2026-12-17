import { DOCUMENT } from '@angular/common';
import { Injectable, OnDestroy, inject } from '@angular/core';
import { SwUpdate, VersionReadyEvent } from '@angular/service-worker';
import type {
    UpdateHostAdapter,
    UpdatePlatform,
    UpdateStateSnapshot,
    UpdateUnsubscribe,
} from '@memberjunction/interactive-component-types';
import { BehaviorSubject, Observable, Subject } from 'rxjs';
import { DEFAULT_CLIENT_VERSION, IsVersionBelowMinimum, SwUpdateHostAdapter } from './sw-update-host-adapter';
import { UPDATE_HOST_ADAPTER_CONFIG } from './update-host-adapter.config';
import { UPDATE_HOST_ADAPTER } from './update-host-adapter.tokens';

/**
 * How often (in ms) UpdateNotificationService should ask the host update
 * adapter to check for a new version while the window/tab is visible.
 * Checks are skipped while hidden and triggered when becoming visible again.
 */
const DEFAULT_POLL_INTERVAL_MS = 15 * 60 * 1000; // 15-minute polling interval balancing update responsiveness with network overhead

const WINDOW_DEBUG_KEY = '__mjUpdateNotificationService__';

declare global {
    interface Window {
        __mjUpdateNotificationService__?: UpdateNotificationService;
    }
}

/**
 * Coordinates notifying the user when a new app version is available or when
 * backend policy enforces a mandatory upgrade (`'store-upgrade-required'`).
 *
 * Delegates update lifecycle operations to the injected {@link UPDATE_HOST_ADAPTER}
 * (defaulting to {@link SwUpdateHostAdapter} in web browsers; Desktop Electron and
 * Mobile shells supply platform-specific adapters via DI). All browser DOM access
 * flows exclusively through Angular's `inject(DOCUMENT)` for multi-window safety.
 */
@Injectable({ providedIn: 'root' })
export class UpdateNotificationService implements OnDestroy {
    private readonly doc = inject(DOCUMENT);
    private readonly adapter: UpdateHostAdapter = inject(UPDATE_HOST_ADAPTER);
    private readonly config = inject(UPDATE_HOST_ADAPTER_CONFIG, { optional: true });
    private readonly swUpdate = inject(SwUpdate, { optional: true });

    private readonly _updateAvailable$ = new BehaviorSubject<boolean>(false);
    private readonly _updateState$: BehaviorSubject<UpdateStateSnapshot>;
    private readonly _destroy$ = new Subject<void>();

    private adapterUnsubscribe: UpdateUnsubscribe | null = null;
    private pollHandle: ReturnType<typeof setInterval> | null = null;
    private visibilityListener: (() => void) | null = null;
    private pollIntervalMs = DEFAULT_POLL_INTERVAL_MS;
    private dismissedForSession = false;
    private dismissedVersion: string | null = null;

    constructor() {
        const initialSnapshot = this.resolveInitialSnapshot();
        this._updateState$ = new BehaviorSubject<UpdateStateSnapshot>(initialSnapshot);

        let receivedFirstSnapshot = false;
        this.adapterUnsubscribe = this.adapter.subscribe((snapshot: UpdateStateSnapshot) => {
            receivedFirstSnapshot = true;
            this.handleAdapterSnapshot(snapshot);
        });

        if (!receivedFirstSnapshot) {
            this.handleAdapterSnapshot(initialSnapshot);
        }

        if (this.isAdapterActive()) {
            this.StartAutoCheck(DEFAULT_POLL_INTERVAL_MS);
            this.exposeDebugHandle();
        }
    }

    /** Stream of full {@link UpdateStateSnapshot} transitions from the host adapter. */
    public get UpdateState$(): Observable<UpdateStateSnapshot> {
        return this._updateState$.asObservable();
    }

    /** Synchronous accessor for the latest {@link UpdateStateSnapshot}. */
    public get CurrentUpdateState(): UpdateStateSnapshot {
        return this._updateState$.value;
    }

    /** True when backend version policy requires a non-dismissible client/store upgrade. */
    public get IsStoreUpgradeRequired(): boolean {
        return this._updateState$.value.status === 'store-upgrade-required';
    }

    /** True when the user has dismissed an optional `'ready-to-apply'` prompt for this session. */
    public get IsSessionDismissed(): boolean {
        return this.dismissedForSession;
    }

    /** Platform tag reported by the active {@link UpdateHostAdapter}, if any. */
    public get AdapterPlatform(): UpdatePlatform | undefined {
        return this._updateState$.value.platform ?? this.adapter.platform;
    }

    /**
     * Emits `true` when an update prompt should be displayed (`'ready-to-apply'`
     * unless dismissed for this session, or `'store-upgrade-required'` which is
     * never dismissible).
     */
    public get UpdateAvailable$(): Observable<boolean> {
        return this._updateAvailable$.asObservable();
    }

    /** @deprecated Use {@link UpdateAvailable$}. */
    public get updateAvailable$(): Observable<boolean> {
        return this.UpdateAvailable$;
    }

    /** Synchronous accessor for whether the update prompt is currently visible. */
    public get IsUpdateAvailable(): boolean {
        return this._updateAvailable$.value;
    }

    /** @deprecated Use {@link IsUpdateAvailable}. */
    public get isUpdateAvailable(): boolean {
        return this.IsUpdateAvailable;
    }

    /** True if the underlying `SwUpdate` API is active (SW registered + supported). */
    public get IsServiceWorkerEnabled(): boolean {
        if (this.adapter instanceof SwUpdateHostAdapter) {
            return this.adapter.IsEnabled;
        }
        return Boolean(this.swUpdate?.isEnabled);
    }

    /** @deprecated Use {@link IsServiceWorkerEnabled}. */
    public get isServiceWorkerEnabled(): boolean {
        return this.IsServiceWorkerEnabled;
    }

    /** The most recent `VERSION_READY` event from `SwUpdate`, if any. */
    public get LastVersionEvent(): VersionReadyEvent | null {
        if (this.adapter instanceof SwUpdateHostAdapter) {
            return this.adapter.LastVersionEvent;
        }
        return null;
    }

    /** @deprecated Use {@link LastVersionEvent}. */
    public get lastVersionEvent(): VersionReadyEvent | null {
        return this.LastVersionEvent;
    }

    /**
     * Start a periodic update check on the given interval. Pass `0` or a
     * non-positive value to disable periodic polling.
     */
    public StartAutoCheck(intervalMs: number): void {
        this.StopAutoCheck();
        this.pollIntervalMs = intervalMs;
        if (!this.isAdapterActive() || intervalMs <= 0) {
            return;
        }

        this.pollHandle = setInterval(() => {
            if (!this.doc.hidden) {
                void this.CheckForUpdate();
            }
        }, intervalMs);

        this.visibilityListener = () => {
            if (!this.doc.hidden) {
                void this.CheckForUpdate();
            }
        };
        this.doc.addEventListener('visibilitychange', this.visibilityListener);
    }

    /** @deprecated Use {@link StartAutoCheck}. */
    public startAutoCheck(intervalMs: number): void {
        this.StartAutoCheck(intervalMs);
    }

    /** Stop the periodic poll started by {@link StartAutoCheck}. */
    public StopAutoCheck(): void {
        if (this.pollHandle !== null) {
            clearInterval(this.pollHandle);
            this.pollHandle = null;
        }
        if (this.visibilityListener) {
            this.doc.removeEventListener('visibilitychange', this.visibilityListener);
            this.visibilityListener = null;
        }
    }

    /** @deprecated Use {@link StopAutoCheck}. */
    public stopAutoCheck(): void {
        this.StopAutoCheck();
    }

    /**
     * Apply the staged update via the active {@link UpdateHostAdapter}.
     * For `'store-upgrade-required'`, keeps the mandatory banner visible while
     * delegating to the adapter (e.g. for native store redirect on mobile/desktop).
     */
    public async ApplyUpdate(): Promise<void> {
        if (this.IsStoreUpgradeRequired) {
            try {
                await this.adapter.applyUpdate();
            } catch (err) {
                // eslint-disable-next-line no-console
                console.warn('[UpdateNotificationService] applyUpdate rejected during store-upgrade-required:', err);
            }
            return;
        }

        try {
            await this.adapter.applyUpdate();
            this.emitAvailabilityIfChanged(false);
        } catch (err) {
            // eslint-disable-next-line no-console
            console.warn('[UpdateNotificationService] applyUpdate failed:', err);
        }
    }

    /** @deprecated Use {@link ApplyUpdate}. */
    public applyUpdate(): Promise<void> {
        return this.ApplyUpdate();
    }

    /**
     * Dismiss an optional `'ready-to-apply'` prompt for the current session
     * strictly in memory (never persisted in browser storage).
     * No-op when status is `'store-upgrade-required'`.
     */
    public DismissForSession(): void {
        if (this.IsStoreUpgradeRequired) {
            return;
        }
        this.dismissedForSession = true;
        this.dismissedVersion =
            this.CurrentUpdateState.targetVersion ?? this.CurrentUpdateState.currentVersion ?? null;
        this._updateAvailable$.next(false);
    }

    /** @deprecated Use {@link DismissForSession}. */
    public dismissForSession(): void {
        this.DismissForSession();
    }

    /**
     * Trigger an immediate update check through the active {@link UpdateHostAdapter}.
     * Resolves to `true` when an update is ready, a store upgrade is required,
     * or `SwUpdate` reported a new version; returns `false` otherwise.
     */
    public async CheckForUpdate(): Promise<boolean> {
        try {
            const snapshot = await this.adapter.checkForUpdates();
            if (snapshot !== this._updateState$.value) {
                this.handleAdapterSnapshot(snapshot);
            }
            if (snapshot.status === 'ready-to-apply' || snapshot.status === 'store-upgrade-required') {
                return true;
            }
            if (this.adapter instanceof SwUpdateHostAdapter) {
                return this.adapter.LastCheckFoundUpdate;
            }
            return false;
        } catch (err) {
            // eslint-disable-next-line no-console
            console.warn('[UpdateNotificationService] checkForUpdate failed:', err);
            return false;
        }
    }

    /** @deprecated Use {@link CheckForUpdate}. */
    public checkForUpdate(): Promise<boolean> {
        return this.CheckForUpdate();
    }

    /**
     * Protected reload seam preserved for subclasses; delegates through
     * `inject(DOCUMENT).defaultView?.location.reload()`.
     */
    // case-violation-ok-legacy-back-compat: Legacy protected member (>14d) — renaming breaks existing subclasses
    protected PerformReload(): void {
        const reload = this.doc.defaultView?.location?.reload;
        if (typeof reload === 'function') {
            reload.call(this.doc.defaultView?.location);
            return;
        }
        this.doc.location?.reload();
    }

    /** @deprecated Use {@link PerformReload}. */
    protected performReload(): void {
        this.PerformReload();
    }

    public ngOnDestroy(): void {
        this.StopAutoCheck();
        if (this.adapterUnsubscribe) {
            this.adapterUnsubscribe();
            this.adapterUnsubscribe = null;
        }
        const win = this.doc.defaultView;
        if (win && win[WINDOW_DEBUG_KEY] === this) {
            delete win[WINDOW_DEBUG_KEY];
        }
        this._destroy$.next();
        this._destroy$.complete();
        this._updateAvailable$.complete();
        this._updateState$.complete();
    }

    private resolveInitialSnapshot(): UpdateStateSnapshot {
        if (this.adapter instanceof SwUpdateHostAdapter) {
            return this.adapter.CurrentSnapshot;
        }
        const configuredVersion = this.config?.currentVersion?.trim();
        const currentVersion =
            configuredVersion && configuredVersion.length > 0 ? configuredVersion : DEFAULT_CLIENT_VERSION;
        const minVersion = this.config?.minSupportedClientVersion?.trim();
        const normalizedMinVersion = minVersion && minVersion.length > 0 ? minVersion : undefined;
        const status: UpdateStateSnapshot['status'] = IsVersionBelowMinimum(currentVersion, normalizedMinVersion)
            ? 'store-upgrade-required'
            : 'idle';
        return {
            status,
            currentVersion,
            minSupportedClientVersion: normalizedMinVersion,
            releaseNotesUrl: this.config?.releaseNotesUrl,
            platform: this.adapter.platform,
        };
    }

    private isAdapterActive(): boolean {
        if (this.adapter instanceof SwUpdateHostAdapter) {
            return this.adapter.IsEnabled;
        }
        return true;
    }

    private handleAdapterSnapshot(snapshot: UpdateStateSnapshot): void {
        this._updateState$.next(snapshot);

        if (snapshot.status === 'store-upgrade-required') {
            this.dismissedForSession = false;
            this.dismissedVersion = null;
            this.emitAvailabilityIfChanged(true);
            return;
        }

        if (snapshot.status === 'ready-to-apply') {
            const candidateVersion = snapshot.targetVersion ?? snapshot.currentVersion;
            const sameDismissedVersion =
                this.dismissedVersion === null || this.dismissedVersion === candidateVersion;
            if (this.dismissedForSession && sameDismissedVersion) {
                this.emitAvailabilityIfChanged(false);
                return;
            }
            this.dismissedForSession = false;
            this.dismissedVersion = null;
            this.emitAvailabilityIfChanged(true);
            return;
        }

        this.emitAvailabilityIfChanged(false);
    }

    private emitAvailabilityIfChanged(available: boolean): void {
        if (this._updateAvailable$.value !== available) {
            this._updateAvailable$.next(available);
        }
    }

    private exposeDebugHandle(): void {
        const win = this.doc.defaultView;
        if (!win) {
            return;
        }
        win[WINDOW_DEBUG_KEY] = this;
    }
}
