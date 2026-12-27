import { Injectable, OnDestroy, inject } from '@angular/core';
import { Observable, Subject, Subscription } from 'rxjs';
import { debounceTime } from 'rxjs/operators';
import {
  DesktopBridgeService,
  type DesktopCompanionAgentSummary,
  type DesktopCompanionBrandLogos,
  type DesktopCompanionRecentItem,
  type DesktopCompanionSummaryPayload,
  type DesktopMiniBarStatePatch,
} from '@memberjunction/ng-auth-services';

/** Default debounce window (ms) for coalescing bursty companion summary stream updates into a single IPC push. */
export const DEFAULT_COMPANION_SUMMARY_DEBOUNCE_MS = 100; // Coalesces rapid startup/navigation stream emissions without perceptible UI lag

/** User identity and optional workspace branding metadata mirrored to desktop companion overlays. */
export interface DesktopCompanionUserInfo {
  readonly DisplayName: string | null;
  readonly BrandName?: string | null;
  readonly BrandLogos?: DesktopCompanionBrandLogos;
  readonly ServerUrl?: string | null;
}

/** Optional reactive streams passed by Explorer shell components to keep Electron companion overlays in sync. */
export interface DesktopCompanionAutoSyncOptions {
  /** Stream emitting `true` for dark mode and `false` for light mode. */
  readonly IsDarkTheme$?: Observable<boolean>;
  /** Stream emitting the signed-in user's display name and optional brand/server metadata. */
  readonly User$?: Observable<DesktopCompanionUserInfo>;
  /** Stream emitting available AI agents for Quick Summon selection. */
  readonly Agents$?: Observable<readonly DesktopCompanionAgentSummary[]>;
  /** Stream emitting recent conversation threads for Quick Summon and Tray Popover. */
  readonly RecentThreads$?: Observable<readonly DesktopCompanionRecentItem[]>;
  /** Stream emitting recent notifications for Tray Popover. */
  readonly RecentNotifications$?: Observable<readonly DesktopCompanionRecentItem[]>;
  /** Stream emitting the current unread notification count. */
  readonly UnreadNotifications$?: Observable<number>;
  /** Stream emitting live realtime call/session patches for the Floating Realtime Mini-Bar. */
  readonly CallState$?: Observable<DesktopMiniBarStatePatch>;
  /** Optional debounce window (ms) for coalescing summary stream updates; defaults to {@link DEFAULT_COMPANION_SUMMARY_DEBOUNCE_MS}. */
  readonly SummaryDebounceMs?: number;
}

/**
 * Mirrors live MJ Explorer state (theme, user/brand info, AI agents, recent threads, unread
 * notification counts, and active realtime call state) into the Electron companion overlays
 * (Quick Summon, Tray Popover, and Floating Realtime Mini-Bar) via {@link DesktopBridgeService}.
 *
 * Strictly a zero-cost no-op outside Electron (`DesktopBridgeService.IsElectron === false`).
 */
@Injectable({
  providedIn: 'root',
})
export class DesktopCompanionSyncService implements OnDestroy {
  private readonly desktopBridge = inject(DesktopBridgeService);
  private autoSyncSubscription: Subscription | null = null;
  private summaryFlushSubject: Subject<void> | null = null;
  private pendingSummaryPatch: DesktopCompanionSummaryPayload | null = null;

  /** Returns `true` when running inside Electron where companion syncing is active. */
  public get IsDesktopHost(): boolean {
    return this.desktopBridge.IsElectron;
  }

  /** Returns `true` while {@link StartAutoSync} subscriptions are currently active. */
  public get IsAutoSyncActive(): boolean {
    return this.autoSyncSubscription !== null;
  }

  /** Mirrors the active light/dark theme into Electron companion overlays. */
  public async SyncTheme(isDark: boolean): Promise<boolean> {
    if (!this.desktopBridge.IsElectron) {
      return false;
    }
    return this.pushSummarySafe(buildThemePatch(isDark));
  }

  /** Mirrors the signed-in user's display name and optional workspace branding into companion overlays. */
  public async SyncUser(
    displayName: string | null,
    brandName?: string | null,
    options?: {
      readonly BrandLogos?: DesktopCompanionBrandLogos;
      readonly ServerUrl?: string | null;
    }
  ): Promise<boolean> {
    if (!this.desktopBridge.IsElectron) {
      return false;
    }
    return this.pushSummarySafe(
      buildUserPatch({
        DisplayName: displayName,
        BrandName: brandName,
        BrandLogos: options?.BrandLogos,
        ServerUrl: options?.ServerUrl,
      })
    );
  }

  /** Mirrors the available AI agent roster into companion overlays (Quick Summon agent picker). */
  public async SyncAgents(agents: readonly DesktopCompanionAgentSummary[]): Promise<boolean> {
    if (!this.desktopBridge.IsElectron) {
      return false;
    }
    return this.pushSummarySafe(buildAgentsPatch(agents));
  }

  /** Mirrors recent conversation threads into companion overlays (Quick Summon / Tray Popover). */
  public async SyncRecentThreads(threads: readonly DesktopCompanionRecentItem[]): Promise<boolean> {
    if (!this.desktopBridge.IsElectron) {
      return false;
    }
    return this.pushSummarySafe(buildRecentThreadsPatch(threads));
  }

  /** Mirrors recent notification items into companion overlays (Tray Popover). */
  public async SyncRecentNotifications(notifications: readonly DesktopCompanionRecentItem[]): Promise<boolean> {
    if (!this.desktopBridge.IsElectron) {
      return false;
    }
    return this.pushSummarySafe(buildRecentNotificationsPatch(notifications));
  }

  /** Mirrors the unread notification count (clamped to a non-negative integer) into companion overlays. */
  public async SyncUnreadNotifications(count: number): Promise<boolean> {
    if (!this.desktopBridge.IsElectron) {
      return false;
    }
    return this.pushSummarySafe(buildUnreadNotificationsPatch(count));
  }

  /** Mirrors an arbitrary strongly-typed companion summary patch into Electron companion overlays. */
  public async SyncSummary(patch: DesktopCompanionSummaryPayload): Promise<boolean> {
    if (!this.desktopBridge.IsElectron) {
      return false;
    }
    return this.pushSummarySafe(patch);
  }

  /** Mirrors live realtime voice/video/screen-share call state into the Floating Realtime Mini-Bar. */
  public async SyncCallState(patch: DesktopMiniBarStatePatch): Promise<boolean> {
    if (!this.desktopBridge.IsElectron) {
      return false;
    }
    try {
      return await this.desktopBridge.UpdateMiniBarState(patch);
    } catch {
      return false;
    }
  }

  /**
   * Subscribes to optional Explorer state streams and mirrors updates into Electron companion
   * overlays. Summary stream bursts are debounced into merged IPC payloads, while realtime call
   * state updates forward immediately.
   *
   * Strictly a zero-cost no-op in web browsers (no streams are subscribed).
   */
  public StartAutoSync(options?: DesktopCompanionAutoSyncOptions): void {
    if (!this.desktopBridge.IsElectron) {
      return;
    }
    this.Stop();
    if (!options) {
      return;
    }

    const subscription = new Subscription();
    const flushSubject = new Subject<void>();
    const debounceMs = resolveDebounceMs(options.SummaryDebounceMs);

    const flushStream = debounceMs > 0 ? flushSubject.pipe(debounceTime(debounceMs)) : flushSubject.asObservable();
    subscription.add(
      flushStream.subscribe(() => {
        this.flushPendingSummary();
      })
    );

    this.wireSummaryStreams(options, subscription, flushSubject);
    this.wireCallStateStream(options, subscription);

    this.autoSyncSubscription = subscription;
    this.summaryFlushSubject = flushSubject;
  }

  /** Unsubscribes all auto-sync streams and cancels any pending debounced summary push. */
  public Stop(): void {
    if (this.autoSyncSubscription) {
      this.autoSyncSubscription.unsubscribe();
      this.autoSyncSubscription = null;
    }
    this.pendingSummaryPatch = null;
    if (this.summaryFlushSubject) {
      this.summaryFlushSubject.complete();
      this.summaryFlushSubject = null;
    }
  }

  public ngOnDestroy(): void {
    this.Stop();
  }

  private wireSummaryStreams(
    options: DesktopCompanionAutoSyncOptions,
    subscription: Subscription,
    flushSubject: Subject<void>
  ): void {
    if (options.IsDarkTheme$) {
      subscription.add(
        options.IsDarkTheme$.subscribe((isDark) => {
          this.enqueueSummaryPatch(buildThemePatch(isDark), flushSubject);
        })
      );
    }
    if (options.User$) {
      subscription.add(
        options.User$.subscribe((userInfo) => {
          this.enqueueSummaryPatch(buildUserPatch(userInfo), flushSubject);
        })
      );
    }
    if (options.Agents$) {
      subscription.add(
        options.Agents$.subscribe((agents) => {
          this.enqueueSummaryPatch(buildAgentsPatch(agents), flushSubject);
        })
      );
    }
    if (options.RecentThreads$) {
      subscription.add(
        options.RecentThreads$.subscribe((threads) => {
          this.enqueueSummaryPatch(buildRecentThreadsPatch(threads), flushSubject);
        })
      );
    }
    if (options.RecentNotifications$) {
      subscription.add(
        options.RecentNotifications$.subscribe((notifications) => {
          this.enqueueSummaryPatch(buildRecentNotificationsPatch(notifications), flushSubject);
        })
      );
    }
    if (options.UnreadNotifications$) {
      subscription.add(
        options.UnreadNotifications$.subscribe((count) => {
          this.enqueueSummaryPatch(buildUnreadNotificationsPatch(count), flushSubject);
        })
      );
    }
  }

  private wireCallStateStream(options: DesktopCompanionAutoSyncOptions, subscription: Subscription): void {
    if (!options.CallState$) {
      return;
    }
    subscription.add(
      options.CallState$.subscribe((patch) => {
        void this.SyncCallState(patch);
      })
    );
  }

  private enqueueSummaryPatch(patch: DesktopCompanionSummaryPayload, flushSubject: Subject<void>): void {
    this.pendingSummaryPatch = {
      ...(this.pendingSummaryPatch ?? {}),
      ...patch,
    };
    flushSubject.next();
  }

  private flushPendingSummary(): void {
    const payload = this.pendingSummaryPatch;
    this.pendingSummaryPatch = null;
    if (!payload) {
      return;
    }
    void this.pushSummarySafe(payload);
  }

  private async pushSummarySafe(payload: DesktopCompanionSummaryPayload): Promise<boolean> {
    try {
      return await this.desktopBridge.UpdateCompanionSummary(payload);
    } catch {
      return false;
    }
  }
}

function resolveDebounceMs(value: number | undefined): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    return DEFAULT_COMPANION_SUMMARY_DEBOUNCE_MS;
  }
  return Math.max(0, Math.floor(value));
}

function buildThemePatch(isDark: boolean): DesktopCompanionSummaryPayload {
  return { Theme: isDark ? 'dark' : 'light' };
}

function buildUserPatch(info: DesktopCompanionUserInfo): DesktopCompanionSummaryPayload {
  const trimmedUser = typeof info.DisplayName === 'string' ? info.DisplayName.trim() : '';
  const trimmedBrand = typeof info.BrandName === 'string' ? info.BrandName.trim() : '';
  const trimmedServerUrl = typeof info.ServerUrl === 'string' ? info.ServerUrl.trim() : '';
  return {
    ConnectionStatus: trimmedUser.length > 0 ? 'connected' : 'disconnected',
    UserName: trimmedUser,
    ...(trimmedBrand.length > 0 ? { BrandDisplayName: trimmedBrand } : {}),
    ...(info.BrandLogos ? { BrandLogos: info.BrandLogos } : {}),
    ...(trimmedServerUrl.length > 0 ? { ServerUrl: trimmedServerUrl } : {}),
  };
}

function buildAgentsPatch(agents: readonly DesktopCompanionAgentSummary[]): DesktopCompanionSummaryPayload {
  const sanitized = agents
    .filter((agent) => typeof agent.Id === 'string' && agent.Id.trim().length > 0 && typeof agent.Name === 'string' && agent.Name.trim().length > 0)
    .map((agent) => ({ Id: agent.Id.trim(), Name: agent.Name.trim() }));
  return { AvailableAgents: sanitized };
}

function buildRecentThreadsPatch(threads: readonly DesktopCompanionRecentItem[]): DesktopCompanionSummaryPayload {
  return { RecentThreads: [...threads] };
}

function buildRecentNotificationsPatch(notifications: readonly DesktopCompanionRecentItem[]): DesktopCompanionSummaryPayload {
  return { RecentNotifications: [...notifications] };
}

function buildUnreadNotificationsPatch(count: number): DesktopCompanionSummaryPayload {
  const normalized = Math.max(0, Math.floor(Number.isFinite(count) ? count : 0));
  return { UnreadNotificationCount: normalized };
}
