/**
 * @fileoverview One-tap update banner / pill controller driven by {@link UpdateHostAdapter}.
 *
 * Keeps session dismissal strictly in-memory (never browser web-storage APIs),
 * renders a dismissible one-tap reload pill for `'ready-to-apply'`, and enforces a
 * non-dismissible upgrade gate for `'store-upgrade-required'`.
 */

import type {
    UpdateHostAdapter,
    UpdateStateSnapshot,
    UpdateUnsubscribe,
} from '@memberjunction/interactive-component-types';

/** Visual mode of the mobile update banner/pill. */
export type UpdateBannerMode = 'hidden' | 'ready-pill' | 'store-gate';

/** Immutable presentation state consumed by {@link UpdateBanner}. */
export interface UpdateBannerPresentation {
    Visible: boolean;
    Mode: UpdateBannerMode;
    Title: string;
    Subtitle: string;
    ActionLabel: string;
    CanDismiss: boolean;
    IsApplying: boolean;
    ErrorMessage: string | null;
    Snapshot: UpdateStateSnapshot;
}

/** Listener notified whenever {@link UpdateBannerPresentation} changes. */
export type UpdateBannerListener = (presentation: UpdateBannerPresentation) => void;

/**
 * Pure controller bridging any {@link UpdateHostAdapter} to a one-tap banner/pill UI.
 */
export class UpdateBannerController {
    private readonly adapter: UpdateHostAdapter;
    private readonly listeners = new Set<UpdateBannerListener>();
    private readonly unsubscribeAdapter: UpdateUnsubscribe;

    private snapshot: UpdateStateSnapshot;
    private dismissedTargetKey: string | null = null;
    private isApplying = false;
    private disposed = false;

    constructor(adapter: UpdateHostAdapter, initialSnapshot?: UpdateStateSnapshot) {
        this.adapter = adapter;
        this.snapshot = initialSnapshot ?? {
            status: 'idle',
            currentVersion: '0.1.0',
            platform: adapter.platform ?? 'mobile',
        };
        this.unsubscribeAdapter = this.adapter.subscribe((next) => {
            this.handleSnapshotUpdate(next);
        });
    }

    /** Returns the latest {@link UpdateBannerPresentation}. */
    public GetPresentation(): UpdateBannerPresentation {
        return this.computePresentation();
    }

    /** Subscribes to presentation updates and returns an idempotent unsubscribe handle. */
    public Subscribe(listener: UpdateBannerListener): UpdateUnsubscribe {
        this.listeners.add(listener);
        let active = true;
        return () => {
            if (!active) return;
            active = false;
            this.listeners.delete(listener);
        };
    }

    /** Triggers a background update check on the underlying adapter. */
    public async CheckForUpdates(): Promise<UpdateStateSnapshot> {
        const result = await this.adapter.checkForUpdates();
        this.handleSnapshotUpdate(result);
        return result;
    }

    /** One-tap action handler (`Reload` for OTA ready-to-apply, `Update Now` for store-upgrade-required). */
    public async TapApply(): Promise<void> {
        if (this.isApplying) return;
        this.isApplying = true;
        this.emit();
        try {
            await this.adapter.applyUpdate();
        } finally {
            this.isApplying = false;
            this.emit();
        }
    }

    /**
     * Dismisses the optional `'ready-pill'` for the current staged target version in memory.
     * Strict no-op when `status === 'store-upgrade-required'`.
     */
    public Dismiss(): void {
        if (this.snapshot.status === 'store-upgrade-required') {
            return;
        }
        if (this.snapshot.status !== 'ready-to-apply') {
            return;
        }
        this.dismissedTargetKey = this.snapshot.targetVersion ?? '__staged__';
        this.emit();
    }

    /** Detaches from the underlying {@link UpdateHostAdapter}. */
    public Dispose(): void {
        if (this.disposed) return;
        this.disposed = true;
        this.unsubscribeAdapter();
        this.listeners.clear();
    }

    private handleSnapshotUpdate(next: UpdateStateSnapshot): void {
        this.snapshot = next;
        if (next.status === 'store-upgrade-required') {
            // Mandatory store upgrade always overrides any earlier optional dismissal.
            this.dismissedTargetKey = null;
        }
        this.emit();
    }

    private computePresentation(): UpdateBannerPresentation {
        const snap = this.snapshot;
        if (snap.status === 'store-upgrade-required') {
            const minVer = snap.minSupportedClientVersion ? ` (v${snap.minSupportedClientVersion}+)` : '';
            return {
                Visible: true,
                Mode: 'store-gate',
                Title: 'App update required',
                Subtitle: `This version is no longer supported. Update from the store${minVer} to continue.`,
                ActionLabel: 'Update Now',
                CanDismiss: false,
                IsApplying: this.isApplying,
                ErrorMessage: snap.error?.message ?? null,
                Snapshot: snap,
            };
        }

        if (snap.status === 'ready-to-apply') {
            const targetKey = snap.targetVersion ?? '__staged__';
            const isDismissed = this.dismissedTargetKey === targetKey;
            return {
                Visible: !isDismissed,
                Mode: 'ready-pill',
                Title: 'Update ready',
                Subtitle: snap.targetVersion
                    ? `Version ${snap.targetVersion} downloaded — tap to reload`
                    : 'Tap to reload with the latest update',
                ActionLabel: 'Reload',
                CanDismiss: true,
                IsApplying: this.isApplying,
                ErrorMessage: snap.error?.message ?? null,
                Snapshot: snap,
            };
        }

        return {
            Visible: false,
            Mode: 'hidden',
            Title: '',
            Subtitle: '',
            ActionLabel: '',
            CanDismiss: true,
            IsApplying: false,
            ErrorMessage: snap.error?.message ?? null,
            Snapshot: snap,
        };
    }

    private emit(): void {
        const presentation = this.computePresentation();
        for (const listener of this.listeners) {
            listener(presentation);
        }
    }
}
