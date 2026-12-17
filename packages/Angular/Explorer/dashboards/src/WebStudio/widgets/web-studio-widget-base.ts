/**
 * @fileoverview Shared load lifecycle for the compiled Web Studio Home/Dashboard widgets.
 *
 * The dashboard renderer (`ComponentPartComponent`) assigns `Panel` BEFORE Angular runs `ngOnInit`,
 * and the inherited `Panel` setter calls `onPanelChanged()` → `loadContent()` immediately. Left alone,
 * a widget then loads a second time from `initialize()`, and whichever response lands last wins —
 * possibly the stale one. This base:
 *
 * - defers every Panel-triggered load until the widget is initialized, then coalesces all loads
 *   requested in the same turn (initial mount, Panel changes) into ONE queued `loadContent()`;
 * - stamps each load with a generation and drops any response, error, or reset that belongs to a
 *   superseded load or arrives after the widget was destroyed.
 */
import { Directive } from '@angular/core';
import type { IMetadataProvider } from '@memberjunction/core';
import { BaseDashboardPart } from '@memberjunction/ng-dashboard-viewer';
import type { DashboardPanel } from '@memberjunction/ng-dashboard-viewer';
import { WidgetErrorMessage } from './web-studio-widget-helpers';

/** How one widget fetches, applies and clears its data inside {@link WebStudioWidgetBase.RunLoad}. */
export interface WebStudioWidgetLoad<T> {
    /** Entity that must exist in the provider's metadata for the widget to load anything. */
    RequiredEntity: string;
    /** Fetches the widget's data through `provider`. Throws on failure. */
    Fetch: (provider: IMetadataProvider) => Promise<T>;
    /** Applies a current (non-stale) result to the widget's display state. */
    Apply: (data: T) => void;
    /** Clears the widget's display state (entity absent, or the load failed). */
    Reset: () => void;
    /** Message shown when the error carries none. */
    ErrorFallback: string;
}

@Directive()
export abstract class WebStudioWidgetBase extends BaseDashboardPart {
    /** True once `cleanup()` ran; nothing may touch state after this. */
    protected IsDestroyed = false;

    private isInitialized = false;
    private loadQueued = false;
    private loadGeneration = 0;

    protected override initialize(): void {
        this.isInitialized = true;
        this.ScheduleLoad();
    }

    /** Panel changes never load directly: before init they are folded into the initial load, after it they coalesce. */
    protected override onPanelChanged(newPanel: DashboardPanel | null, _oldPanel: DashboardPanel | null): void {
        if (newPanel) {
            this.ScheduleLoad();
        }
    }

    protected override cleanup(): void {
        this.IsDestroyed = true;
        this.loadGeneration++; // invalidate any in-flight load
    }

    /** Queues one `loadContent()` for the end of the current turn; repeated calls in the same turn share it. */
    protected ScheduleLoad(): void {
        if (!this.isInitialized || this.IsDestroyed || this.loadQueued) return;
        this.loadQueued = true;
        queueMicrotask(() => {
            this.loadQueued = false;
            if (!this.IsDestroyed) {
                void this.loadContent();
            }
        });
    }

    /** True while `generation` is the newest load and the widget is still alive. */
    protected IsCurrentLoad(generation: number): boolean {
        return !this.IsDestroyed && generation === this.loadGeneration;
    }

    /**
     * Runs one generation-guarded load: resets when the required entity is absent, applies the result
     * only if no newer load started (and the widget is alive), and reports errors the same way.
     */
    protected async RunLoad<T>(load: WebStudioWidgetLoad<T>): Promise<void> {
        const generation = ++this.loadGeneration;
        if (this.IsDestroyed) return;
        this.ErrorMessage = null;
        const provider = this.ProviderToUse;
        if (!provider || typeof provider.EntityByName !== 'function' || !provider.EntityByName(load.RequiredEntity)) {
            this.IsLoading = false;
            load.Reset();
            this.cdr.markForCheck();
            return;
        }
        this.IsLoading = true;
        this.cdr.markForCheck();
        try {
            const data = await load.Fetch(provider);
            if (!this.IsCurrentLoad(generation)) return;
            load.Apply(data);
        } catch (err) {
            if (!this.IsCurrentLoad(generation)) return;
            this.ErrorMessage = WidgetErrorMessage(err instanceof Error ? err : String(err), load.ErrorFallback);
            load.Reset();
        } finally {
            if (this.IsCurrentLoad(generation)) {
                this.IsLoading = false;
                this.cdr.markForCheck();
            }
        }
    }
}
