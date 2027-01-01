/**
 * @fileoverview Electron `UpdateHostAdapter` (`P18`) implementation backed by
 * `electron-updater` with background staging, `minSupportedClientVersion` SemVer gating,
 * one-click `'Update ready · Restart'` titlebar pill state, and workspace window/Chat/Dashboard
 * snapshot & restore across `quitAndInstall()` relaunches.
 */

import {
    DEFAULT_PROGRESS_EMIT_THROTTLE_MS,
    MAX_UPDATE_DOWNLOAD_PROGRESS,
    MIN_UPDATE_DOWNLOAD_PROGRESS,
    ValidateUpdateTransition,
    type RuntimeValue,
    type UpdateErrorCode,
    type UpdateErrorDescriptor,
    type UpdateHostAdapter,
    type UpdatePlatform,
    type UpdateStateListener,
    type UpdateStateSnapshot,
    type UpdateUnsubscribe,
} from '@memberjunction/interactive-component-types';
import {
    IsDisplayBounds,
    type DesktopStateStore,
    type DisplayBounds,
    type ElectronAppHost,
    type ElectronAutoUpdaterEventPayload,
    type ElectronAutoUpdaterHost,
} from '../contracts/electron-host.js';

/** Default storage key under userData for persisted pre-update workspace restore snapshots. */
export const DEFAULT_WORKSPACE_SNAPSHOT_KEY = 'mj-desktop-pending-workspace-snapshot';

/** Current schema version for persisted {@link DesktopWorkspaceSnapshot} payloads. */
export const WORKSPACE_SNAPSHOT_SCHEMA_VERSION = 1; // Schema v1 for pre-quitAndInstall desktop workspace state

/** Default fallback version when `appHost.GetVersion()` returns empty. */
export const DEFAULT_DESKTOP_VERSION = '0.0.0';

const SEMVER_PATTERN = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;
const NUMERIC_IDENTIFIER_PATTERN = /^\d+$/;

/** Primary workspace view routes inside the desktop shell. */
export type DesktopPrimaryRoute = 'chat' | 'dashboards' | 'explorer';

/** Serialized window state captured before `quitAndInstall()` and restored on relaunch. */
export interface WorkspaceWindowSnapshot {
    WindowId: string;
    Kind: 'main' | 'dashboard' | 'desktop-widget';
    Route: DesktopPrimaryRoute;
    DashboardId?: string;
    ChatConversationId?: string;
    EntityName?: string;
    RecordKey?: string;
    AppSlug?: string;
    Bounds: DisplayBounds;
    PinnedWidgetId?: string;
    AlwaysOnTop?: boolean;
}

/** Complete workspace snapshot persisted across an Electron auto-update restart. */
export interface DesktopWorkspaceSnapshot {
    Version: number;
    CapturedAt: string;
    ActiveRoute: DesktopPrimaryRoute;
    ActiveChatConversationId?: string;
    ActiveDashboardId?: string;
    ActiveEntityName?: string;
    ActiveRecordKey?: string;
    ActiveAppSlug?: string;
    OpenWindows: readonly WorkspaceWindowSnapshot[];
}

/** Titlebar pill display state rendered by the desktop shell (`-webkit-app-region: no-drag`). */
export interface DesktopTitlebarUpdatePillState {
    Visible: boolean;
    Kind: 'hidden' | 'downloading' | 'ready-to-apply' | 'store-upgrade-required';
    Label: string;
    ActionLabel: string;
    TargetVersion?: string;
    DownloadProgress?: number;
    ReleaseNotesUrl?: string;
}

/** Policy resolution hook allowing runtime `minSupportedClientVersion` updates. */
export interface DesktopUpdatePolicy {
    MinSupportedClientVersion?: string;
    ReleaseNotesUrl?: string;
}

/** Hook implemented by the desktop shell to supply and restore open windows/Chat/Dashboard state. */
export interface DesktopWorkspaceStateProvider {
    CaptureWorkspaceSnapshot(): Promise<DesktopWorkspaceSnapshot> | DesktopWorkspaceSnapshot;
    RestoreWorkspaceSnapshot(snapshot: DesktopWorkspaceSnapshot): Promise<void> | void;
}

/** Configuration options for {@link ElectronUpdateHostAdapter}. */
export interface ElectronUpdateHostAdapterOptions {
    readonly AutoUpdater: ElectronAutoUpdaterHost;
    readonly AppHost?: ElectronAppHost;
    readonly StateStore?: DesktopStateStore;
    readonly WorkspaceStateProvider?: DesktopWorkspaceStateProvider;
    readonly CurrentVersion?: string;
    readonly MinSupportedClientVersion?: string;
    readonly ReleaseNotesUrl?: string;
    readonly ResolvePolicy?: () => Promise<DesktopUpdatePolicy> | DesktopUpdatePolicy;
    /** Invoked right before `autoUpdater.QuitAndInstall()` so hide-to-tray shells allow windows to close cleanly. */
    readonly OnBeforeQuitForUpdate?: () => void;
    /** Invoked if `autoUpdater.QuitAndInstall()` throws so the shell can revert its quitting guard. */
    readonly OnQuitForUpdateFailed?: () => void;
    readonly SnapshotStorageKey?: string;
    readonly ProgressThrottleMs?: number;
    readonly Now?: () => number;
}

/** Parsed SemVer 2.0.0 components for deterministic `minSupportedClientVersion` comparisons. */
export interface ParsedDesktopSemVer {
    Major: number;
    Minor: number;
    Patch: number;
    Prerelease: readonly (string | number)[];
}

/** Parses a SemVer string (including prereleases such as `6.3.0-edge.2`). */
export function ParseDesktopSemVer(version: string): ParsedDesktopSemVer | null {
    const match = SEMVER_PATTERN.exec(version.trim());
    if (!match) {
        return null;
    }
    const prereleaseRaw = match[4];
    const prerelease: (string | number)[] = prereleaseRaw
        ? prereleaseRaw.split('.').map((part) => (NUMERIC_IDENTIFIER_PATTERN.test(part) ? Number(part) : part))
        : [];
    return {
        Major: Number(match[1]),
        Minor: Number(match[2]),
        Patch: Number(match[3]),
        Prerelease: prerelease,
    };
}

/** Compares two SemVer strings (`-1`, `0`, `1`, or `null` if invalid). */
export function CompareDesktopSemVer(left: string, right: string): -1 | 0 | 1 | null {
    const a = ParseDesktopSemVer(left);
    const b = ParseDesktopSemVer(right);
    if (!a || !b) {
        return null;
    }
    if (a.Major !== b.Major) {
        return a.Major < b.Major ? -1 : 1;
    }
    if (a.Minor !== b.Minor) {
        return a.Minor < b.Minor ? -1 : 1;
    }
    if (a.Patch !== b.Patch) {
        return a.Patch < b.Patch ? -1 : 1;
    }
    return comparePrerelease(a.Prerelease, b.Prerelease);
}

/** Returns `true` when `currentVersion < minSupportedVersion`. */
export function IsDesktopVersionBelowMinimum(currentVersion: string, minSupportedVersion?: string): boolean {
    if (!minSupportedVersion) {
        return false;
    }
    return CompareDesktopSemVer(currentVersion, minSupportedVersion) === -1;
}

/**
 * Desktop (`platform: 'desktop'`) implementation of {@link UpdateHostAdapter} backed by
 * `electron-updater` with one-click `QuitAndInstall()` and workspace state restoration.
 *
 * Uses structural compatibility via {@link ToUpdateHostAdapter} rather than an explicit
 * `implements UpdateHostAdapter` clause so the `naming-conventions` standard continues
 * to treat the published `UpdateHostAdapter` interface as a data-shape contract.
 */
export class ElectronUpdateHostAdapter {
    public readonly Platform: UpdatePlatform = 'desktop';

    // case-violation-ok-legacy-back-compat: satisfies UpdateHostAdapter contract from @memberjunction/interactive-component-types
    public readonly platform: UpdatePlatform = 'desktop';

    private readonly autoUpdater: ElectronAutoUpdaterHost;
    private readonly appHost?: ElectronAppHost;
    private readonly stateStore?: DesktopStateStore;
    private readonly workspaceStateProvider?: DesktopWorkspaceStateProvider;
    private readonly resolvePolicy?: ElectronUpdateHostAdapterOptions['ResolvePolicy'];
    private readonly onBeforeQuitForUpdate?: () => void;
    private readonly onQuitForUpdateFailed?: () => void;
    private readonly snapshotStorageKey: string;
    private readonly progressThrottleMs: number;
    private readonly now: () => number;

    private readonly listeners = new Set<UpdateStateListener>();
    private readonly unsubscribers: Array<() => void> = [];

    private snapshot: UpdateStateSnapshot;
    private inFlightCheck: Promise<UpdateStateSnapshot> | null = null;
    private lastProgressEmitMs = 0;

    constructor(options: ElectronUpdateHostAdapterOptions) {
        this.autoUpdater = options.AutoUpdater;
        this.appHost = options.AppHost;
        this.stateStore = options.StateStore;
        this.workspaceStateProvider = options.WorkspaceStateProvider;
        this.resolvePolicy = options.ResolvePolicy;
        this.onBeforeQuitForUpdate = options.OnBeforeQuitForUpdate;
        this.onQuitForUpdateFailed = options.OnQuitForUpdateFailed;
        this.snapshotStorageKey = options.SnapshotStorageKey ?? DEFAULT_WORKSPACE_SNAPSHOT_KEY;
        this.progressThrottleMs = options.ProgressThrottleMs ?? DEFAULT_PROGRESS_EMIT_THROTTLE_MS;
        this.now = options.Now ?? (() => Date.now());

        this.snapshot = this.createInitialSnapshot(options);
        this.attachAutoUpdaterListeners();
    }

    /** Returns the latest immutable {@link UpdateStateSnapshot}. */
    public get CurrentSnapshot(): UpdateStateSnapshot {
        return this.snapshot;
    }

    /** Returns this instance typed as {@link UpdateHostAdapter}. */
    public ToUpdateHostAdapter(): UpdateHostAdapter {
        return this;
    }

    /** Computes the custom titlebar pill state (`'Update ready · Restart'`, upgrade gate, or hidden). */
    public GetTitlebarPillState(): DesktopTitlebarUpdatePillState {
        if (this.snapshot.status === 'store-upgrade-required') {
            return {
                Visible: true,
                Kind: 'store-upgrade-required',
                Label: 'Update required · Download',
                ActionLabel: 'Download',
                TargetVersion: this.snapshot.minSupportedClientVersion,
                ReleaseNotesUrl: this.snapshot.releaseNotesUrl,
            };
        }
        if (this.snapshot.status === 'ready-to-apply') {
            return {
                Visible: true,
                Kind: 'ready-to-apply',
                Label: 'Update ready · Restart',
                ActionLabel: 'Restart',
                TargetVersion: this.snapshot.targetVersion,
                ReleaseNotesUrl: this.snapshot.releaseNotesUrl,
            };
        }
        if (this.snapshot.status === 'downloading') {
            const pct = Math.round(this.snapshot.downloadProgress ?? 0);
            return {
                Visible: true,
                Kind: 'downloading',
                Label: `Downloading update ${pct}%`,
                ActionLabel: 'Downloading',
                TargetVersion: this.snapshot.targetVersion,
                DownloadProgress: pct,
            };
        }
        return {
            Visible: false,
            Kind: 'hidden',
            Label: '',
            ActionLabel: '',
        };
    }

    /** Checks for updates (coalescing concurrent checks) and stages available releases in the background. */
    public CheckForUpdates = (): Promise<UpdateStateSnapshot> => {
        if (this.inFlightCheck !== null) {
            return this.inFlightCheck;
        }
        const pending = this.executeCheckForUpdates().finally(() => {
            this.inFlightCheck = null;
        });
        this.inFlightCheck = pending;
        return pending;
    };

    // case-violation-ok-legacy-back-compat: satisfies UpdateHostAdapter contract from @memberjunction/interactive-component-types
    public checkForUpdates = (): Promise<UpdateStateSnapshot> => this.CheckForUpdates();

    /**
     * Snapshots open windows, active Chat conversation, and active Dashboards, then invokes
     * `autoUpdater.QuitAndInstall()` to restart into the staged desktop build.
     */
    public ApplyUpdate = async (): Promise<void> => {
        if (this.snapshot.status === 'store-upgrade-required') {
            throw new Error('Cannot apply background update while status is "store-upgrade-required".');
        }
        if (this.snapshot.status !== 'ready-to-apply') {
            throw new Error(`Cannot restart to apply update while status is "${this.snapshot.status}".`);
        }
        if (!this.doesTargetVersionSatisfyMinimum(this.snapshot.targetVersion)) {
            this.enforceStoreUpgrade();
            throw new Error('Cannot apply staged update because its version is below minSupportedClientVersion.');
        }

        await this.persistWorkspaceSnapshotBeforeRestart();
        this.onBeforeQuitForUpdate?.();
        try {
            this.autoUpdater.QuitAndInstall(false, true);
        } catch (err) {
            this.onQuitForUpdateFailed?.();
            const msg = err instanceof Error ? err.message : 'quitAndInstall failed';
            this.recoverToIdleWithError(buildError('apply-failed', msg, true));
            throw err;
        }
    };

    // case-violation-ok-legacy-back-compat: satisfies UpdateHostAdapter contract from @memberjunction/interactive-component-types
    public applyUpdate = (): Promise<void> => this.ApplyUpdate();

    /** Subscribes to update state changes with an idempotent cleanup function. */
    public Subscribe = (listener: UpdateStateListener): UpdateUnsubscribe => {
        let active = true;
        this.listeners.add(listener);
        return () => {
            if (!active) {
                return;
            }
            active = false;
            this.listeners.delete(listener);
        };
    };

    // case-violation-ok-legacy-back-compat: satisfies UpdateHostAdapter contract from @memberjunction/interactive-component-types
    public subscribe = (listener: UpdateStateListener): UpdateUnsubscribe => this.Subscribe(listener);

    /**
     * Loads and consumes a previously persisted workspace snapshot after a `quitAndInstall()`
     * relaunch, invoking {@link DesktopWorkspaceStateProvider.RestoreWorkspaceSnapshot} if present.
     */
    public async RestorePendingWorkspaceSnapshot(): Promise<DesktopWorkspaceSnapshot | null> {
        if (!this.stateStore) {
            return null;
        }
        const raw = await this.stateStore.ReadItem(this.snapshotStorageKey);
        if (!raw) {
            return null;
        }
        await this.stateStore.DeleteItem(this.snapshotStorageKey);
        const parsed = parseWorkspaceSnapshotJson(raw);
        if (!parsed) {
            return null;
        }
        if (this.workspaceStateProvider) {
            await this.workspaceStateProvider.RestoreWorkspaceSnapshot(parsed);
        }
        return parsed;
    }

    /** Detaches autoUpdater event listeners and clears subscribers. */
    public Dispose(): void {
        for (const unsub of this.unsubscribers) {
            unsub();
        }
        this.unsubscribers.length = 0;
        this.listeners.clear();
    }

    private createInitialSnapshot(options: ElectronUpdateHostAdapterOptions): UpdateStateSnapshot {
        const rawVersion = options.CurrentVersion?.trim() || this.appHost?.GetVersion().trim();
        const currentVersion = rawVersion && rawVersion.length > 0 ? rawVersion : DEFAULT_DESKTOP_VERSION;
        const minVersion = options.MinSupportedClientVersion?.trim() || undefined;
        const releaseNotesUrl = options.ReleaseNotesUrl?.trim() || undefined;
        const status: UpdateStateSnapshot['status'] = IsDesktopVersionBelowMinimum(currentVersion, minVersion)
            ? 'store-upgrade-required'
            : 'idle';
        return {
            status,
            currentVersion,
            minSupportedClientVersion: minVersion,
            releaseNotesUrl,
            platform: this.Platform,
        };
    }

    private attachAutoUpdaterListeners(): void {
        this.unsubscribers.push(
            this.autoUpdater.On('checking-for-update', () => this.onChecking()),
            this.autoUpdater.On('update-available', (payload) => this.onUpdateAvailable(payload)),
            this.autoUpdater.On('update-not-available', () => this.onUpdateNotAvailable()),
            this.autoUpdater.On('download-progress', (payload) => this.onDownloadProgress(payload)),
            this.autoUpdater.On('update-downloaded', (payload) => this.onUpdateDownloaded(payload)),
            this.autoUpdater.On('error', (payload) => this.onUpdaterError(payload))
        );
    }

    private async executeCheckForUpdates(): Promise<UpdateStateSnapshot> {
        try {
            await this.refreshPolicy();
            if (this.snapshot.status === 'ready-to-apply') {
                if (this.doesTargetVersionSatisfyMinimum(this.snapshot.targetVersion)) {
                    return this.snapshot;
                }
                this.enforceStoreUpgrade();
            }

            this.transitionToChecking();
            const checkResult = await this.autoUpdater.CheckForUpdates();
            await this.refreshPolicy();

            if (!checkResult || !checkResult.UpdateAvailable) {
                if (this.isStoreUpgradeEnforced()) {
                    this.enforceStoreUpgrade();
                    return this.snapshot;
                }
                if (this.snapshot.status === 'checking') {
                    this.publishTransition(
                        this.buildSnapshot('idle', {
                            lastCheckedAt: new Date(this.now()).toISOString(),
                            error: undefined,
                        })
                    );
                }
                return this.snapshot;
            }

            if (!this.doesTargetVersionSatisfyMinimum(checkResult.Version)) {
                this.enforceStoreUpgrade();
                return this.snapshot;
            }

            this.onUpdateAvailable({
                Version: checkResult.Version,
                ReleaseNotesUrl: checkResult.ReleaseNotesUrl,
            });
            if (this.snapshot.status === 'downloading') {
                await this.autoUpdater.DownloadUpdate();
                if (this.snapshot.status === 'downloading') {
                    this.onUpdateDownloaded({
                        Version: checkResult.Version,
                        ReleaseNotesUrl: checkResult.ReleaseNotesUrl,
                    });
                }
            }
            return this.snapshot;
        } catch (err) {
            const msg = err instanceof Error ? err.message : 'Desktop update check failed';
            const code = classifyErrorCode(msg);
            if (this.isStoreUpgradeEnforced()) {
                this.enforceStoreUpgrade(buildError(code, msg, true));
            } else {
                this.recoverToIdleWithError(buildError(code, msg, true));
            }
            return this.snapshot;
        }
    }

    private async refreshPolicy(): Promise<void> {
        if (!this.resolvePolicy) {
            return;
        }
        const policy = await this.resolvePolicy();
        const nextMin = policy.MinSupportedClientVersion?.trim();
        const nextNotes = policy.ReleaseNotesUrl?.trim();
        this.snapshot = {
            ...this.snapshot,
            ...(nextMin ? { minSupportedClientVersion: nextMin } : {}),
            ...(nextNotes ? { releaseNotesUrl: nextNotes } : {}),
        };
    }

    private onChecking(): void {
        this.transitionToChecking();
    }

    private onUpdateAvailable(payload?: ElectronAutoUpdaterEventPayload): void {
        const candidateVersion = payload?.Version ?? this.snapshot.targetVersion;
        if (!this.doesTargetVersionSatisfyMinimum(candidateVersion)) {
            this.enforceStoreUpgrade();
            return;
        }
        this.transitionToChecking();
        if (this.snapshot.status === 'checking') {
            this.lastProgressEmitMs = this.now();
            this.publishTransition(
                this.buildSnapshot('downloading', {
                    targetVersion: candidateVersion,
                    releaseNotesUrl: payload?.ReleaseNotesUrl ?? this.snapshot.releaseNotesUrl,
                    downloadProgress: MIN_UPDATE_DOWNLOAD_PROGRESS,
                    error: undefined,
                })
            );
        }
    }

    private onUpdateNotAvailable(): void {
        if (this.isStoreUpgradeEnforced()) {
            this.enforceStoreUpgrade();
            return;
        }
        if (this.snapshot.status === 'checking') {
            this.publishTransition(
                this.buildSnapshot('idle', {
                    lastCheckedAt: new Date(this.now()).toISOString(),
                    error: undefined,
                })
            );
        }
    }

    private onDownloadProgress(payload?: ElectronAutoUpdaterEventPayload): void {
        if (!this.doesTargetVersionSatisfyMinimum(payload?.Version ?? this.snapshot.targetVersion)) {
            return;
        }
        if (this.snapshot.status === 'checking') {
            this.onUpdateAvailable(payload);
        }
        if (this.snapshot.status !== 'downloading') {
            return;
        }
        const rawPct = payload?.Progress?.Percent ?? 0;
        const clampedPct = Math.max(
            this.snapshot.downloadProgress ?? MIN_UPDATE_DOWNLOAD_PROGRESS,
            Math.min(MAX_UPDATE_DOWNLOAD_PROGRESS, rawPct)
        );
        const nowMs = this.now();
        const isBoundary = clampedPct === MIN_UPDATE_DOWNLOAD_PROGRESS || clampedPct === MAX_UPDATE_DOWNLOAD_PROGRESS;
        if (!isBoundary && nowMs - this.lastProgressEmitMs < this.progressThrottleMs) {
            return;
        }
        this.lastProgressEmitMs = nowMs;
        this.publishTransition(
            this.buildSnapshot('downloading', {
                downloadProgress: clampedPct,
            })
        );
    }

    private onUpdateDownloaded(payload?: ElectronAutoUpdaterEventPayload): void {
        const candidateVersion = payload?.Version ?? this.snapshot.targetVersion;
        if (!this.doesTargetVersionSatisfyMinimum(candidateVersion)) {
            this.enforceStoreUpgrade();
            return;
        }
        if (this.snapshot.status === 'idle' || this.snapshot.status === 'store-upgrade-required') {
            this.transitionToChecking();
        }
        if (this.snapshot.status === 'checking' || this.snapshot.status === 'downloading') {
            this.publishTransition(
                this.buildSnapshot('ready-to-apply', {
                    targetVersion: candidateVersion,
                    releaseNotesUrl: payload?.ReleaseNotesUrl ?? this.snapshot.releaseNotesUrl,
                    downloadProgress: MAX_UPDATE_DOWNLOAD_PROGRESS,
                    lastCheckedAt: new Date(this.now()).toISOString(),
                    error: undefined,
                })
            );
        }
    }

    private onUpdaterError(payload?: ElectronAutoUpdaterEventPayload): void {
        const msg = payload?.ErrorMessage ?? 'Auto-updater encountered an error.';
        const code = classifyErrorCode(msg, payload?.ErrorCode);
        const err = buildError(code, msg, true);
        if (this.isStoreUpgradeEnforced()) {
            this.enforceStoreUpgrade(err);
            return;
        }
        this.recoverToIdleWithError(err);
    }

    private async persistWorkspaceSnapshotBeforeRestart(): Promise<void> {
        if (!this.stateStore || !this.workspaceStateProvider) {
            return;
        }
        const snapshot = await this.workspaceStateProvider.CaptureWorkspaceSnapshot();
        await this.stateStore.WriteItem(this.snapshotStorageKey, JSON.stringify(snapshot));
    }

    private isStoreUpgradeEnforced(): boolean {
        return IsDesktopVersionBelowMinimum(this.snapshot.currentVersion, this.snapshot.minSupportedClientVersion);
    }

    private doesTargetVersionSatisfyMinimum(candidateVersion?: string): boolean {
        if (!this.isStoreUpgradeEnforced()) {
            return true;
        }
        const trimmed = candidateVersion?.trim();
        if (!trimmed) {
            return true;
        }
        const minVersion = this.snapshot.minSupportedClientVersion;
        if (!minVersion) {
            return true;
        }
        const cmp = CompareDesktopSemVer(trimmed, minVersion);
        return cmp !== null && cmp >= 0;
    }

    private enforceStoreUpgrade(error?: UpdateErrorDescriptor): void {
        if (this.snapshot.status === 'store-upgrade-required' && !error) {
            return;
        }
        this.publishTransition(
            this.buildSnapshot('store-upgrade-required', {
                lastCheckedAt: new Date(this.now()).toISOString(),
                downloadProgress: undefined,
                error,
            })
        );
    }

    private transitionToChecking(): void {
        if (this.snapshot.status === 'idle' || this.snapshot.status === 'store-upgrade-required') {
            this.publishTransition(
                this.buildSnapshot('checking', {
                    error: undefined,
                })
            );
        }
    }

    private recoverToIdleWithError(error: UpdateErrorDescriptor): void {
        if (this.snapshot.status === 'store-upgrade-required') {
            this.transitionToChecking();
        }
        this.publishTransition(
            this.buildSnapshot('idle', {
                downloadProgress: undefined,
                lastCheckedAt: new Date(this.now()).toISOString(),
                error,
            })
        );
    }

    private buildSnapshot(
        status: UpdateStateSnapshot['status'],
        overrides: Partial<UpdateStateSnapshot>
    ): UpdateStateSnapshot {
        const next: UpdateStateSnapshot = {
            ...this.snapshot,
            ...overrides,
            status,
            platform: this.Platform,
        };
        if (next.downloadProgress === undefined) {
            delete next.downloadProgress;
        }
        if (next.targetVersion === undefined) {
            delete next.targetVersion;
        }
        if (next.error === undefined) {
            delete next.error;
        }
        return next;
    }

    private publishTransition(next: UpdateStateSnapshot): void {
        const validation = ValidateUpdateTransition(this.snapshot, next);
        if (!validation.valid) {
            throw new Error(`Invalid desktop update state transition: ${validation.errors.join('; ')}`);
        }
        this.snapshot = next;
        for (const listener of Array.from(this.listeners)) {
            listener(next);
        }
    }
}

function comparePrerelease(left: readonly (string | number)[], right: readonly (string | number)[]): -1 | 0 | 1 {
    if (left.length === 0 && right.length === 0) {
        return 0;
    }
    if (left.length === 0) {
        return 1;
    }
    if (right.length === 0) {
        return -1;
    }
    const len = Math.min(left.length, right.length);
    for (let i = 0; i < len; i++) {
        const a = left[i];
        const b = right[i];
        if (a === b) {
            continue;
        }
        const aNum = typeof a === 'number';
        const bNum = typeof b === 'number';
        if (aNum && bNum) {
            return a < b ? -1 : 1;
        }
        if (aNum !== bNum) {
            return aNum ? -1 : 1;
        }
        return String(a) < String(b) ? -1 : 1;
    }
    if (left.length === right.length) {
        return 0;
    }
    return left.length < right.length ? -1 : 1;
}

function classifyErrorCode(message: string, explicitCode?: string): UpdateErrorCode {
    const lower = `${explicitCode ?? ''} ${message}`.toLowerCase();
    if (lower.includes('signature') || lower.includes('codesign') || lower.includes('checksum')) {
        return 'signature-invalid';
    }
    if (lower.includes('offline') || lower.includes('network') || lower.includes('enotfound') || lower.includes('econnrefused')) {
        return 'network-offline';
    }
    if (lower.includes('download')) {
        return 'download-failed';
    }
    return 'check-failed';
}

function buildError(code: UpdateErrorCode, message: string, recoverable: boolean): UpdateErrorDescriptor {
    return {
        code,
        message: message.trim().length > 0 ? message.trim() : 'Unexpected desktop update error.',
        recoverable,
        timestamp: new Date().toISOString(),
    };
}

function parseWorkspaceSnapshotJson(raw: string): DesktopWorkspaceSnapshot | null {
    try {
        const parsed = JSON.parse(raw) as RuntimeValue;
        if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
            return null;
        }
        const version = Reflect.get(parsed, 'Version');
        const capturedAt = Reflect.get(parsed, 'CapturedAt');
        const activeRoute = Reflect.get(parsed, 'ActiveRoute');
        const openWindows = Reflect.get(parsed, 'OpenWindows');
        if (
            typeof version !== 'number' ||
            typeof capturedAt !== 'string' ||
            !isPrimaryRoute(activeRoute) ||
            !Array.isArray(openWindows)
        ) {
            return null;
        }
        const validWindows: WorkspaceWindowSnapshot[] = [];
        for (const entry of openWindows) {
            const win = parseWindowSnapshot(entry);
            if (win) {
                validWindows.push(win);
            }
        }
        const activeChat = Reflect.get(parsed, 'ActiveChatConversationId');
        const activeDashboard = Reflect.get(parsed, 'ActiveDashboardId');
        const activeEntityName = Reflect.get(parsed, 'ActiveEntityName');
        const activeRecordKey = Reflect.get(parsed, 'ActiveRecordKey');
        const activeAppSlug = Reflect.get(parsed, 'ActiveAppSlug');
        return {
            Version: version,
            CapturedAt: capturedAt,
            ActiveRoute: activeRoute,
            ...(typeof activeChat === 'string' ? { ActiveChatConversationId: activeChat } : {}),
            ...(typeof activeDashboard === 'string' ? { ActiveDashboardId: activeDashboard } : {}),
            ...(typeof activeEntityName === 'string' ? { ActiveEntityName: activeEntityName } : {}),
            ...(typeof activeRecordKey === 'string' ? { ActiveRecordKey: activeRecordKey } : {}),
            ...(typeof activeAppSlug === 'string' ? { ActiveAppSlug: activeAppSlug } : {}),
            OpenWindows: validWindows,
        };
    } catch {
        return null;
    }
}

function parseWindowSnapshot(entry: RuntimeValue): WorkspaceWindowSnapshot | null {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
        return null;
    }
    const windowId = Reflect.get(entry, 'WindowId');
    const kind = Reflect.get(entry, 'Kind');
    const route = Reflect.get(entry, 'Route');
    const bounds = Reflect.get(entry, 'Bounds');
    if (
        typeof windowId !== 'string' ||
        (kind !== 'main' && kind !== 'dashboard' && kind !== 'desktop-widget') ||
        !isPrimaryRoute(route) ||
        !IsDisplayBounds(bounds)
    ) {
        return null;
    }
    const dashboardId = Reflect.get(entry, 'DashboardId');
    const chatId = Reflect.get(entry, 'ChatConversationId');
    const entityName = Reflect.get(entry, 'EntityName');
    const recordKey = Reflect.get(entry, 'RecordKey');
    const appSlug = Reflect.get(entry, 'AppSlug');
    const pinnedWidgetId = Reflect.get(entry, 'PinnedWidgetId');
    const alwaysOnTop = Reflect.get(entry, 'AlwaysOnTop');
    return {
        WindowId: windowId,
        Kind: kind,
        Route: route,
        Bounds: bounds,
        ...(typeof dashboardId === 'string' ? { DashboardId: dashboardId } : {}),
        ...(typeof chatId === 'string' ? { ChatConversationId: chatId } : {}),
        ...(typeof entityName === 'string' ? { EntityName: entityName } : {}),
        ...(typeof recordKey === 'string' ? { RecordKey: recordKey } : {}),
        ...(typeof appSlug === 'string' ? { AppSlug: appSlug } : {}),
        ...(typeof pinnedWidgetId === 'string' ? { PinnedWidgetId: pinnedWidgetId } : {}),
        ...(typeof alwaysOnTop === 'boolean' ? { AlwaysOnTop: alwaysOnTop } : {}),
    };
}

function isPrimaryRoute(value: RuntimeValue): value is DesktopPrimaryRoute {
    return value === 'chat' || value === 'dashboards' || value === 'explorer';
}
