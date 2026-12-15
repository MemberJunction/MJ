import { DOCUMENT } from '@angular/common';
import { Injectable, OnDestroy, inject } from '@angular/core';
import { SwUpdate, VersionEvent, VersionReadyEvent } from '@angular/service-worker';
import {
    MAX_UPDATE_DOWNLOAD_PROGRESS,
    MIN_UPDATE_DOWNLOAD_PROGRESS,
    UpdateErrorCode,
    UpdateErrorDescriptor,
    UpdateHostAdapter,
    UpdatePlatform,
    UpdateStateListener,
    UpdateStateSnapshot,
    UpdateUnsubscribe,
    ValidateUpdateTransition,
} from '@memberjunction/interactive-component-types';
import { EMPTY, Subject } from 'rxjs';
import { catchError, takeUntil } from 'rxjs/operators';
import { SHELL_WINDOW_HOST_ADAPTER } from './shell-host-adapters';
import { UPDATE_HOST_ADAPTER_CONFIG } from './update-host-adapter.config';

/**
 * Fallback version string when {@link UpdateHostAdapterConfig.currentVersion}
 * is omitted, ensuring `UpdateStateSnapshot.currentVersion` stays non-empty.
 */
export const DEFAULT_CLIENT_VERSION = '0.0.0';

const SEMVER_PATTERN = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;
const NUMERIC_IDENTIFIER_PATTERN = /^\d+$/;

/**
 * Parsed SemVer 2.0.0 components used for deterministic version policy checks.
 */
export interface ParsedSemVer {
    Major: number;
    Minor: number;
    Patch: number;
    Prerelease: readonly (string | number)[];
}

/**
 * Parses a SemVer string (including optional leading `v`, prerelease tags such as
 * `-edge.2`, and `+build` metadata). Returns `null` when invalid.
 */
export function ParseSemVer(version: string): ParsedSemVer | null {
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

function comparePrereleaseIdentifiers(
    left: readonly (string | number)[],
    right: readonly (string | number)[]
): number {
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
        const aIsNum = typeof a === 'number';
        const bIsNum = typeof b === 'number';
        if (aIsNum && bIsNum) {
            return a < b ? -1 : 1;
        }
        if (aIsNum !== bIsNum) {
            return aIsNum ? -1 : 1;
        }
        return String(a) < String(b) ? -1 : 1;
    }
    if (left.length === right.length) {
        return 0;
    }
    return left.length < right.length ? -1 : 1;
}

/**
 * Deterministically compares two SemVer strings according to SemVer 2.0.0 precedence.
 * Returns `-1` (`left < right`), `0` (`left == right`), `1` (`left > right`),
 * or `null` if either string is not valid SemVer.
 */
export function CompareSemVer(left: string, right: string): -1 | 0 | 1 | null {
    const parsedLeft = ParseSemVer(left);
    const parsedRight = ParseSemVer(right);
    if (!parsedLeft || !parsedRight) {
        return null;
    }
    if (parsedLeft.Major !== parsedRight.Major) {
        return parsedLeft.Major < parsedRight.Major ? -1 : 1;
    }
    if (parsedLeft.Minor !== parsedRight.Minor) {
        return parsedLeft.Minor < parsedRight.Minor ? -1 : 1;
    }
    if (parsedLeft.Patch !== parsedRight.Patch) {
        return parsedLeft.Patch < parsedRight.Patch ? -1 : 1;
    }
    const preResult = comparePrereleaseIdentifiers(parsedLeft.Prerelease, parsedRight.Prerelease);
    if (preResult < 0) {
        return -1;
    }
    if (preResult > 0) {
        return 1;
    }
    return 0;
}

/**
 * Returns `true` when both versions parse as SemVer and `currentVersion < minSupportedVersion`.
 */
export function IsVersionBelowMinimum(currentVersion: string, minSupportedVersion?: string): boolean {
    if (!minSupportedVersion) {
        return false;
    }
    const cmp = CompareSemVer(currentVersion, minSupportedVersion);
    return cmp === -1;
}

function extractTargetVersion(version: { hash: string; appData?: object }): string | undefined {
    if (version.appData && typeof version.appData === 'object') {
        const appVersion = Reflect.get(version.appData, 'version');
        if (typeof appVersion === 'string' && appVersion.trim().length > 0) {
            return appVersion.trim();
        }
    }
    return version.hash && version.hash.trim().length > 0 ? version.hash.trim() : undefined;
}

function extractErrorMessage(err: Error | string | null | undefined): string {
    if (err instanceof Error && err.message.trim().length > 0) {
        return err.message.trim();
    }
    if (typeof err === 'string' && err.trim().length > 0) {
        return err.trim();
    }
    return 'Update operation failed.';
}

function classifyCheckErrorCode(err: Error | string | null | undefined, doc: Document): UpdateErrorCode {
    const online = doc.defaultView?.navigator?.onLine;
    if (online === false) {
        return 'network-offline';
    }
    const message = extractErrorMessage(err).toLowerCase();
    if (
        message.includes('offline') ||
        message.includes('network') ||
        message.includes('failed to fetch') ||
        message.includes('internet_disconnected')
    ) {
        return 'network-offline';
    }
    return 'check-failed';
}

function buildErrorDescriptor(code: UpdateErrorCode, message: string, recoverable: boolean): UpdateErrorDescriptor {
    return {
        code,
        message: message.trim().length > 0 ? message.trim() : 'Unexpected update error.',
        recoverable,
        timestamp: new Date().toISOString(),
    };
}

/**
 * Web implementation of {@link UpdateHostAdapter} backed by Angular `SwUpdate`
 * and multi-window-safe `inject(DOCUMENT)`.
 */
@Injectable({ providedIn: 'root' })
export class SwUpdateHostAdapter implements OnDestroy {
    public readonly Platform: UpdatePlatform = 'web';

    // case-violation-ok-legacy-back-compat: satisfies UpdateHostAdapter contract from @memberjunction/interactive-component-types
    public readonly platform: UpdatePlatform = 'web';

    private readonly swUpdate = inject(SwUpdate, { optional: true });
    private readonly doc = inject(DOCUMENT);
    private readonly config = inject(UPDATE_HOST_ADAPTER_CONFIG, { optional: true });
    private readonly windowHost = inject(SHELL_WINDOW_HOST_ADAPTER, { optional: true });

    private readonly listeners = new Set<UpdateStateListener>();
    private readonly destroy$ = new Subject<void>();

    private snapshot: UpdateStateSnapshot;
    private inFlightCheck: Promise<UpdateStateSnapshot> | null = null;
    private lastVersionEvent: VersionReadyEvent | null = null;
    private lastCheckFoundUpdate = false;

    constructor() {
        this.snapshot = this.resolveInitialSnapshot();
        this.attachSwSubscriptions();
    }

    /** Latest immutable update state snapshot. */
    public get CurrentSnapshot(): UpdateStateSnapshot {
        return this.snapshot;
    }

    /** True when Angular `SwUpdate` is registered and enabled. */
    public get IsEnabled(): boolean {
        return Boolean(this.swUpdate?.isEnabled);
    }

    /** Most recent `VERSION_READY` event received from `SwUpdate`, if any. */
    public get LastVersionEvent(): VersionReadyEvent | null {
        return this.lastVersionEvent;
    }

    /** Whether the latest `SwUpdate.checkForUpdate()` call reported an update. */
    public get LastCheckFoundUpdate(): boolean {
        return this.lastCheckFoundUpdate;
    }

    /** Returns this adapter typed as {@link UpdateHostAdapter} to verify structural compatibility at compile time. */
    public ToUpdateHostAdapter(): UpdateHostAdapter {
        return this;
    }

    /**
     * Checks for updates (coalescing concurrent calls onto one in-flight promise),
     * enforces `minSupportedClientVersion` policy, and recovers cleanly to `'idle'`
     * with an {@link UpdateErrorDescriptor} on transient failures.
     */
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
     * Activates a staged Service Worker update (when supported) and reloads the
     * active window through the injectable reload seam. Rejects when status is
     * `'store-upgrade-required'`.
     */
    public ApplyUpdate = async (): Promise<void> => {
        if (this.snapshot.status === 'store-upgrade-required') {
            throw new Error('Cannot apply OTA update while status is "store-upgrade-required".');
        }

        if (this.swUpdate?.isEnabled && typeof this.swUpdate.activateUpdate === 'function') {
            try {
                await this.swUpdate.activateUpdate();
            } catch (err) {
                const typedErr = err instanceof Error || typeof err === 'string' ? err : undefined;
                const error = buildErrorDescriptor('apply-failed', extractErrorMessage(typedErr), true);
                this.recoverToIdleWithError(error);
                throw err;
            }
        }

        this.PerformReload();

        if (this.snapshot.status === 'ready-to-apply') {
            this.publishTransition(
                this.buildSnapshot('idle', {
                    currentVersion: this.snapshot.targetVersion ?? this.snapshot.currentVersion,
                    targetVersion: undefined,
                    downloadProgress: undefined,
                    error: undefined,
                })
            );
        }
    };

    // case-violation-ok-legacy-back-compat: satisfies UpdateHostAdapter contract from @memberjunction/interactive-component-types
    public applyUpdate = (): Promise<void> => this.ApplyUpdate();

    /**
     * Subscribes to state snapshot transitions and returns an idempotent
     * unsubscribe callback.
     */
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
     * Injectable reload seam backed by `UPDATE_HOST_ADAPTER_CONFIG.reloadHandler`,
     * {@link SHELL_WINDOW_HOST_ADAPTER}, or `DOCUMENT.defaultView?.location.reload()`.
     */
    // case-violation-ok-legacy-back-compat: Legacy protected member (>14d) — renaming breaks existing subclasses
    protected PerformReload(): void {
        if (this.config?.reloadHandler) {
            this.config.reloadHandler();
            return;
        }
        if (this.windowHost) {
            this.windowHost.Reload();
            return;
        }
        const reload = this.doc.defaultView?.location?.reload;
        if (typeof reload === 'function') {
            reload.call(this.doc.defaultView?.location);
            return;
        }
        this.doc.location?.reload();
    }

    public ngOnDestroy(): void {
        this.destroy$.next();
        this.destroy$.complete();
        this.listeners.clear();
    }

    private resolveInitialSnapshot(): UpdateStateSnapshot {
        const rawVersion = this.config?.currentVersion?.trim();
        const currentVersion = rawVersion && rawVersion.length > 0 ? rawVersion : DEFAULT_CLIENT_VERSION;
        const minVersion = this.config?.minSupportedClientVersion?.trim();
        const normalizedMinVersion = minVersion && minVersion.length > 0 ? minVersion : undefined;
        const releaseNotesUrl = this.config?.releaseNotesUrl?.trim();
        const status: UpdateStateSnapshot['status'] = IsVersionBelowMinimum(currentVersion, normalizedMinVersion)
            ? 'store-upgrade-required'
            : 'idle';

        return {
            status,
            currentVersion,
            minSupportedClientVersion: normalizedMinVersion,
            releaseNotesUrl: releaseNotesUrl && releaseNotesUrl.length > 0 ? releaseNotesUrl : undefined,
            platform: this.platform,
        };
    }

    private attachSwSubscriptions(): void {
        if (!this.swUpdate?.isEnabled || !this.swUpdate.versionUpdates) {
            return;
        }

        this.swUpdate.versionUpdates
            .pipe(
                catchError((err: Error | string | null | undefined) => {
                    const error = buildErrorDescriptor('check-failed', extractErrorMessage(err), true);
                    this.recoverToIdleWithError(error);
                    return EMPTY;
                }),
                takeUntil(this.destroy$)
            )
            .subscribe((event: VersionEvent) => {
                this.handleVersionEvent(event);
            });

        if (this.swUpdate.unrecoverable) {
            this.swUpdate.unrecoverable
                .pipe(takeUntil(this.destroy$))
                .subscribe((event) => {
                    const error = buildErrorDescriptor(
                        'apply-failed',
                        event.reason || 'Service worker entered an unrecoverable state.',
                        false
                    );
                    this.recoverToIdleWithError(error);
                });
        }
    }

    private handleVersionEvent(event: VersionEvent): void {
        switch (event.type) {
            case 'VERSION_DETECTED':
                this.handleVersionDetected(extractTargetVersion(event.version));
                break;
            case 'VERSION_READY':
                this.handleVersionReady(event);
                break;
            case 'VERSION_INSTALLATION_FAILED':
                this.handleVersionInstallationFailed(event.error);
                break;
            case 'NO_NEW_VERSION_DETECTED':
                this.handleNoNewVersionDetected();
                break;
        }
    }

    private handleVersionDetected(targetVersion?: string): void {
        if (this.isStoreUpgradeEnforced()) {
            this.enforceStoreUpgradeState();
            return;
        }
        this.transitionToChecking();
        if (this.snapshot.status === 'checking') {
            this.publishTransition(
                this.buildSnapshot('downloading', {
                    targetVersion: targetVersion ?? this.snapshot.targetVersion,
                    downloadProgress: MIN_UPDATE_DOWNLOAD_PROGRESS,
                    error: undefined,
                })
            );
        }
    }

    private handleVersionReady(event: VersionReadyEvent): void {
        this.lastVersionEvent = event;
        if (this.isStoreUpgradeEnforced()) {
            this.enforceStoreUpgradeState();
            return;
        }
        this.transitionToChecking();
        const targetVersion = extractTargetVersion(event.latestVersion);
        if (this.snapshot.status === 'checking' || this.snapshot.status === 'downloading') {
            this.publishTransition(
                this.buildSnapshot('ready-to-apply', {
                    targetVersion: targetVersion ?? this.snapshot.targetVersion,
                    downloadProgress: MAX_UPDATE_DOWNLOAD_PROGRESS,
                    lastCheckedAt: new Date().toISOString(),
                    error: undefined,
                })
            );
        }
    }

    private handleVersionInstallationFailed(errorMessage: string): void {
        const error = buildErrorDescriptor('download-failed', errorMessage, true);
        if (this.isStoreUpgradeEnforced()) {
            this.enforceStoreUpgradeState(error);
            return;
        }
        this.recoverToIdleWithError(error);
    }

    private handleNoNewVersionDetected(): void {
        if (this.isStoreUpgradeEnforced()) {
            this.enforceStoreUpgradeState();
            return;
        }
        if (this.snapshot.status === 'checking') {
            this.publishTransition(
                this.buildSnapshot('idle', {
                    lastCheckedAt: new Date().toISOString(),
                    error: undefined,
                })
            );
        }
    }

    private async executeCheckForUpdates(): Promise<UpdateStateSnapshot> {
        if (this.isStoreUpgradeEnforced()) {
            this.enforceStoreUpgradeState();
            return this.snapshot;
        }

        if (this.snapshot.status === 'ready-to-apply') {
            return this.snapshot;
        }

        this.transitionToChecking();

        if (!this.swUpdate?.isEnabled) {
            this.lastCheckFoundUpdate = false;
            if (this.snapshot.status === 'checking') {
                this.publishTransition(
                    this.buildSnapshot('idle', {
                        lastCheckedAt: new Date().toISOString(),
                        error: undefined,
                    })
                );
            }
            return this.snapshot;
        }

        try {
            const found = await this.swUpdate.checkForUpdate();
            this.lastCheckFoundUpdate = Boolean(found);

            if (this.isStoreUpgradeEnforced()) {
                this.enforceStoreUpgradeState();
                return this.snapshot;
            }

            if (this.snapshot.status === 'checking') {
                this.publishTransition(
                    this.buildSnapshot('idle', {
                        lastCheckedAt: new Date().toISOString(),
                        error: undefined,
                    })
                );
            }
            return this.snapshot;
        } catch (err) {
            this.lastCheckFoundUpdate = false;
            const typedErr = err instanceof Error || typeof err === 'string' ? err : undefined;
            const error = buildErrorDescriptor(
                classifyCheckErrorCode(typedErr, this.doc),
                extractErrorMessage(typedErr),
                true
            );
            if (this.isStoreUpgradeEnforced()) {
                this.enforceStoreUpgradeState(error);
            } else {
                this.recoverToIdleWithError(error);
            }
            return this.snapshot;
        }
    }

    private isStoreUpgradeEnforced(): boolean {
        return IsVersionBelowMinimum(this.snapshot.currentVersion, this.snapshot.minSupportedClientVersion);
    }

    private enforceStoreUpgradeState(error?: UpdateErrorDescriptor): void {
        if (this.snapshot.status === 'store-upgrade-required' && !error) {
            return;
        }
        this.publishTransition(
            this.buildSnapshot('store-upgrade-required', {
                lastCheckedAt: new Date().toISOString(),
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
                lastCheckedAt: new Date().toISOString(),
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
            platform: this.platform,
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
            throw new Error(`Invalid update state transition: ${validation.errors.join('; ')}`);
        }
        this.snapshot = next;
        for (const listener of Array.from(this.listeners)) {
            listener(next);
        }
    }
}
