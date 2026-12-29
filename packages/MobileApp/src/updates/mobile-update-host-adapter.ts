/**
 * @fileoverview P18 Mobile implementation of {@link UpdateHostAdapter} backed by
 * `expo-updates` (OTA bundles) and App Store / Google Play binary upgrade checks
 * via SemVer `minSupportedClientVersion` policy.
 */

import * as Updates from 'expo-updates';
import Constants from 'expo-constants';
import { Linking, Platform } from 'react-native';
import {
    MAX_UPDATE_DOWNLOAD_PROGRESS,
    MIN_UPDATE_DOWNLOAD_PROGRESS,
    ValidateUpdateTransition,
    type UpdateErrorCode,
    type UpdateErrorDescriptor,
    type UpdateHostAdapter,
    type UpdatePlatform,
    type UpdateStateListener,
    type UpdateStateSnapshot,
    type UpdateUnsubscribe,
} from '@memberjunction/interactive-component-types';

/** Fallback version string when app binary version metadata is unavailable. */
export const DEFAULT_MOBILE_CLIENT_VERSION = '0.1.0';

const SEMVER_PATTERN = /^v?(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;
const NUMERIC_IDENTIFIER_PATTERN = /^\d+$/;
const APP_STORE_ID_PATTERN = /^[1-9]\d{4,15}$/;
const ANDROID_PACKAGE_PATTERN = /^[A-Za-z][A-Za-z0-9_]*(?:\.[A-Za-z0-9_]+)+$/;
const ALLOWED_STORE_SCHEMES = new Set(['https:', 'http:', 'itms-apps:', 'market:']);

/** Parsed SemVer 2.0.0 components for deterministic `minSupportedClientVersion` comparisons. */
export interface ParsedMobileSemVer {
    Major: number;
    Minor: number;
    Patch: number;
    Prerelease: readonly (string | number)[];
}

/** Minimal `expo-updates` client seam used by {@link MobileUpdateHostAdapter}. */
export interface ExpoUpdatesClient {
    readonly IsEnabled: boolean;
    CheckForUpdateAsync: () => Promise<{
        isAvailable: boolean;
        isRollBackToEmbedded?: boolean;
        manifest?: {
            id?: string;
            extra?: {
                expoClient?: {
                    version?: string;
                    extra?: { minSupportedClientVersion?: string; storeUpgradeUrl?: string };
                };
            };
        };
    }>;
    FetchUpdateAsync: () => Promise<{
        isNew: boolean;
        isRollBackToEmbedded?: boolean;
        manifest?: {
            id?: string;
            extra?: {
                expoClient?: {
                    version?: string;
                    extra?: { minSupportedClientVersion?: string; storeUpgradeUrl?: string };
                };
            };
        };
    }>;
    ReloadAsync: () => Promise<void>;
}

/** Configuration options for {@link MobileUpdateHostAdapter}. */
export interface MobileUpdateHostAdapterOptions {
    /** Currently installed native client version (defaults to `Constants.expoConfig.version` or `'0.1.0'`). */
    CurrentVersion?: string;
    /** Minimum supported binary client version enforced by policy (triggers `'store-upgrade-required'`). */
    MinSupportedClientVersion?: string;
    /** Optional async resolver for fetching `minSupportedClientVersion` policy from server/metadata. */
    ResolvePolicy?: () => Promise<{ MinSupportedClientVersion?: string; StoreUpgradeUrl?: string; ReleaseNotesUrl?: string } | null>;
    /** Store URL opened by `applyUpdate()` during `'store-upgrade-required'` (`itms-apps:`, `market:`, or `https:`). */
    StoreUpgradeUrl?: string;
    /** Optional release notes URL surfaced on {@link UpdateStateSnapshot.releaseNotesUrl}. */
    ReleaseNotesUrl?: string;
    /** Optional injectable `expo-updates` client (defaults to the real `expo-updates` module). */
    ExpoUpdates?: ExpoUpdatesClient;
    /** Optional injectable external URL opener (defaults to `Linking.openURL`). */
    OpenUrl?: (url: string) => Promise<void>;
    /** Optional clock seam for deterministic timestamps in tests. */
    NowIso?: () => string;
}

/**
 * Parses a SemVer string (including optional leading `v`, prerelease tags like `-edge.2`,
 * and `+build` metadata). Returns `null` when invalid.
 */
export function ParseSemVer(version: string): ParsedMobileSemVer | null {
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
    right: readonly (string | number)[],
): number {
    if (left.length === 0 && right.length === 0) return 0;
    if (left.length === 0) return 1;
    if (right.length === 0) return -1;

    const len = Math.min(left.length, right.length);
    for (let i = 0; i < len; i++) {
        const a = left[i];
        const b = right[i];
        if (a === b) continue;
        const aIsNum = typeof a === 'number';
        const bIsNum = typeof b === 'number';
        if (aIsNum && bIsNum) return a < b ? -1 : 1;
        if (aIsNum !== bIsNum) return aIsNum ? -1 : 1;
        return String(a) < String(b) ? -1 : 1;
    }
    if (left.length === right.length) return 0;
    return left.length < right.length ? -1 : 1;
}

/**
 * Compares two SemVer 2.0.0 strings (`-1` when `left < right`, `0` equal, `1` greater, `null` invalid).
 */
export function CompareSemVer(left: string, right: string): -1 | 0 | 1 | null {
    const parsedLeft = ParseSemVer(left);
    const parsedRight = ParseSemVer(right);
    if (!parsedLeft || !parsedRight) return null;

    if (parsedLeft.Major !== parsedRight.Major) return parsedLeft.Major < parsedRight.Major ? -1 : 1;
    if (parsedLeft.Minor !== parsedRight.Minor) return parsedLeft.Minor < parsedRight.Minor ? -1 : 1;
    if (parsedLeft.Patch !== parsedRight.Patch) return parsedLeft.Patch < parsedRight.Patch ? -1 : 1;

    const pre = comparePrereleaseIdentifiers(parsedLeft.Prerelease, parsedRight.Prerelease);
    if (pre < 0) return -1;
    if (pre > 0) return 1;
    return 0;
}

/**
 * Returns `true` iff both parse as SemVer and `currentVersion < minSupportedVersion`.
 */
export function IsVersionBelowMinimum(currentVersion: string, minSupportedVersion?: string): boolean {
    if (!minSupportedVersion) return false;
    return CompareSemVer(currentVersion, minSupportedVersion) === -1;
}

function defaultExpoUpdatesClient(): ExpoUpdatesClient {
    return {
        get IsEnabled(): boolean {
            return Updates.isEnabled;
        },
        CheckForUpdateAsync: () => Updates.checkForUpdateAsync() as ReturnType<ExpoUpdatesClient['CheckForUpdateAsync']>,
        FetchUpdateAsync: () => Updates.fetchUpdateAsync() as ReturnType<ExpoUpdatesClient['FetchUpdateAsync']>,
        ReloadAsync: () => Updates.reloadAsync(),
    };
}

/** Minimal Expo config surface needed to derive a branded store upgrade URL. */
export interface MobileStoreExpoConfig {
    readonly AndroidPackage?: string | null;
    readonly IosAppStoreId?: string | null;
}

function readExpoStoreConfig(): MobileStoreExpoConfig {
    const expoConfig = Constants?.expoConfig as
        | {
              android?: { package?: string };
              extra?: { mjBrand?: { iosAppStoreId?: string } };
          }
        | undefined;
    const androidPackage =
        typeof expoConfig?.android?.package === 'string' ? expoConfig.android.package : null;
    const iosAppStoreId =
        typeof expoConfig?.extra?.mjBrand?.iosAppStoreId === 'string'
            ? expoConfig.extra.mjBrand.iosAppStoreId
            : null;
    return {
        AndroidPackage: androidPackage,
        IosAppStoreId: iosAppStoreId,
    };
}

/**
 * Derives the branded App Store / Google Play upgrade URL from Expo config without
 * hardcoded fallback IDs (`id0` or `org.memberjunction.mobile`).
 * Returns `''` when the current platform's store identifier is absent or invalid.
 */
export function ResolveDefaultMobileStoreUrl(
    platformOs: string = Platform?.OS ?? 'ios',
    config?: MobileStoreExpoConfig,
): string {
    const resolved = config ?? readExpoStoreConfig();
    if (platformOs === 'android') {
        const pkg = resolved.AndroidPackage?.trim() ?? '';
        if (pkg.length > 0 && ANDROID_PACKAGE_PATTERN.test(pkg)) {
            return `market://details?id=${encodeURIComponent(pkg)}`;
        }
        return '';
    }
    const appStoreId = resolved.IosAppStoreId?.trim() ?? '';
    if (appStoreId.length > 0 && APP_STORE_ID_PATTERN.test(appStoreId)) {
        return `itms-apps://itunes.apple.com/app/id${appStoreId}`;
    }
    return '';
}

function defaultStoreUrlForPlatform(): string {
    return ResolveDefaultMobileStoreUrl(Platform.OS);
}

function isAllowedStoreUrl(rawUrl: string): boolean {
    try {
        const parsed = new URL(rawUrl.trim());
        return ALLOWED_STORE_SCHEMES.has(parsed.protocol.toLowerCase());
    } catch {
        return false;
    }
}

function extractErrorMessage(err: Error | string | null | undefined): string {
    if (err instanceof Error && err.message.trim().length > 0) return err.message.trim();
    if (typeof err === 'string' && err.trim().length > 0) return err.trim();
    return 'Update check failed.';
}

function classifyErrorCode(err: Error | string | null | undefined, phase: 'check' | 'download' | 'apply'): UpdateErrorCode {
    const msg = extractErrorMessage(err).toLowerCase();
    if (msg.includes('offline') || msg.includes('network') || msg.includes('timed out') || msg.includes('fetch failed')) {
        return 'network-offline';
    }
    if (msg.includes('signature') || msg.includes('code signing') || msg.includes('integrity')) {
        return 'signature-invalid';
    }
    if (phase === 'download') return 'download-failed';
    if (phase === 'apply') return 'apply-failed';
    return 'check-failed';
}

function extractManifestTargetVersion(
    manifest: {
        id?: string;
        extra?: { expoClient?: { version?: string } };
    } | undefined,
): string | undefined {
    const explicitVersion = manifest?.extra?.expoClient?.version;
    if (typeof explicitVersion === 'string' && explicitVersion.trim().length > 0) {
        return explicitVersion.trim();
    }
    if (typeof manifest?.id === 'string' && manifest.id.trim().length > 0) {
        return manifest.id.trim();
    }
    return undefined;
}

function extractManifestMinSupportedVersion(
    manifest: {
        extra?: { expoClient?: { extra?: { minSupportedClientVersion?: string } } };
    } | undefined,
): string | undefined {
    const raw = manifest?.extra?.expoClient?.extra?.minSupportedClientVersion;
    return typeof raw === 'string' && raw.trim().length > 0 ? raw.trim() : undefined;
}

/**
 * Mobile implementation of {@link UpdateHostAdapter} (`platform: 'mobile'`) integrating
 * `expo-updates` OTA bundle checks/downloads/reloads with `minSupportedClientVersion`
 * App Store / Play Store upgrade enforcement.
 */
export class MobileUpdateHostAdapter {
    public readonly Platform: UpdatePlatform = 'mobile';

    // case-violation-ok-legacy-back-compat: satisfies UpdateHostAdapter contract from @memberjunction/interactive-component-types
    public readonly platform: UpdatePlatform = 'mobile';

    private readonly expoUpdates: ExpoUpdatesClient;
    private readonly resolvePolicy?: MobileUpdateHostAdapterOptions['ResolvePolicy'];
    private readonly openUrl: (url: string) => Promise<void>;
    private readonly nowIso: () => string;
    private readonly listeners = new Set<UpdateStateListener>();

    private currentVersion: string;
    private minSupportedClientVersion?: string;
    private storeUpgradeUrl: string;
    private releaseNotesUrl?: string;
    private snapshot: UpdateStateSnapshot;
    private inFlightCheck: Promise<UpdateStateSnapshot> | null = null;

    constructor(options: MobileUpdateHostAdapterOptions = {}) {
        const configVersion = Constants?.expoConfig?.version;
        this.currentVersion =
            options.CurrentVersion?.trim()
            || (typeof configVersion === 'string' && configVersion.trim() ? configVersion.trim() : '')
            || DEFAULT_MOBILE_CLIENT_VERSION;
        this.minSupportedClientVersion = options.MinSupportedClientVersion?.trim() || undefined;
        this.resolvePolicy = options.ResolvePolicy;
        this.storeUpgradeUrl = options.StoreUpgradeUrl?.trim() || defaultStoreUrlForPlatform();
        this.releaseNotesUrl = options.ReleaseNotesUrl?.trim() || undefined;
        this.expoUpdates = options.ExpoUpdates ?? defaultExpoUpdatesClient();
        this.openUrl = options.OpenUrl ?? (async (url: string) => { await Linking.openURL(url); });
        this.nowIso = options.NowIso ?? (() => new Date().toISOString());

        const requiresStoreUpgrade = IsVersionBelowMinimum(this.currentVersion, this.minSupportedClientVersion);
        this.snapshot = {
            status: requiresStoreUpgrade ? 'store-upgrade-required' : 'idle',
            currentVersion: this.currentVersion,
            ...(this.minSupportedClientVersion ? { minSupportedClientVersion: this.minSupportedClientVersion } : {}),
            ...(this.releaseNotesUrl ? { releaseNotesUrl: this.releaseNotesUrl } : {}),
            platform: 'mobile',
        };
    }

    /** Current immutable update state snapshot. */
    public get CurrentSnapshot(): UpdateStateSnapshot {
        return this.snapshot;
    }

    /** Configured App Store / Google Play upgrade URL. */
    public get StoreUpgradeUrl(): string {
        return this.storeUpgradeUrl;
    }

    /** Returns this adapter typed as {@link UpdateHostAdapter} to verify structural compatibility at compile time. */
    public ToUpdateHostAdapter(): UpdateHostAdapter {
        return this;
    }

    /**
     * Updates the runtime minimum supported client version policy and transitions immediately
     * to `'store-upgrade-required'` if `currentVersion < minSupportedClientVersion`.
     */
    public SetMinSupportedClientVersion(minVersion: string | undefined, storeUpgradeUrl?: string): UpdateStateSnapshot {
        this.minSupportedClientVersion = minVersion?.trim() || undefined;
        if (storeUpgradeUrl?.trim()) {
            this.storeUpgradeUrl = storeUpgradeUrl.trim();
        }
        if (IsVersionBelowMinimum(this.currentVersion, this.minSupportedClientVersion)) {
            return this.transitionTo({
                status: 'store-upgrade-required',
                currentVersion: this.currentVersion,
                minSupportedClientVersion: this.minSupportedClientVersion,
                ...(this.releaseNotesUrl ? { releaseNotesUrl: this.releaseNotesUrl } : {}),
                platform: 'mobile',
            });
        }
        return this.snapshot;
    }

    /**
     * Checks for OTA updates via `expo-updates` and evaluates `minSupportedClientVersion`
     * store-upgrade policy. Concurrent calls coalesce onto a single in-flight promise.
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
    public checkForUpdates = (): Promise<UpdateStateSnapshot> => {
        return this.CheckForUpdates();
    };

    /**
     * Applies a staged `'ready-to-apply'` OTA bundle via `Updates.reloadAsync()`, or opens
     * the App Store / Google Play URL when status is `'store-upgrade-required'`.
     */
    public ApplyUpdate = async (): Promise<void> => {
        if (this.snapshot.status === 'store-upgrade-required') {
            if (!this.storeUpgradeUrl) {
                this.emitError('apply-failed', 'No App Store or Google Play upgrade URL is configured for this build.', false);
                return;
            }
            if (!isAllowedStoreUrl(this.storeUpgradeUrl)) {
                this.emitError('apply-failed', 'Configured store upgrade URL uses an unsupported scheme.', false);
                return;
            }
            try {
                await this.openUrl(this.storeUpgradeUrl);
            } catch (err) {
                this.emitError('apply-failed', extractErrorMessage(err as Error | string), true);
            }
            return;
        }

        if (this.snapshot.status !== 'ready-to-apply') {
            return;
        }

        try {
            await this.expoUpdates.ReloadAsync();
            this.transitionTo({
                status: 'idle',
                currentVersion: this.snapshot.targetVersion ?? this.currentVersion,
                ...(this.minSupportedClientVersion ? { minSupportedClientVersion: this.minSupportedClientVersion } : {}),
                ...(this.releaseNotesUrl ? { releaseNotesUrl: this.releaseNotesUrl } : {}),
                lastCheckedAt: this.nowIso(),
                platform: 'mobile',
            });
        } catch (err) {
            this.transitionTo({
                status: 'idle',
                currentVersion: this.currentVersion,
                ...(this.minSupportedClientVersion ? { minSupportedClientVersion: this.minSupportedClientVersion } : {}),
                ...(this.releaseNotesUrl ? { releaseNotesUrl: this.releaseNotesUrl } : {}),
                lastCheckedAt: this.nowIso(),
                platform: 'mobile',
                error: this.buildError('apply-failed', extractErrorMessage(err as Error | string), true),
            });
        }
    };

    // case-violation-ok-legacy-back-compat: satisfies UpdateHostAdapter contract from @memberjunction/interactive-component-types
    public applyUpdate = (): Promise<void> => {
        return this.ApplyUpdate();
    };

    /**
     * Subscribes to immutable {@link UpdateStateSnapshot} emissions and returns an idempotent unsubscribe handle.
     */
    public Subscribe = (listener: UpdateStateListener): UpdateUnsubscribe => {
        this.listeners.add(listener);
        let active = true;
        return () => {
            if (!active) return;
            active = false;
            this.listeners.delete(listener);
        };
    };

    // case-violation-ok-legacy-back-compat: satisfies UpdateHostAdapter contract from @memberjunction/interactive-component-types
    public subscribe = (listener: UpdateStateListener): UpdateUnsubscribe => {
        return this.Subscribe(listener);
    };

    private async executeCheckForUpdates(): Promise<UpdateStateSnapshot> {
        if (this.resolvePolicy) {
            try {
                const policy = await this.resolvePolicy();
                if (policy?.MinSupportedClientVersion) {
                    this.minSupportedClientVersion = policy.MinSupportedClientVersion.trim();
                }
                if (policy?.StoreUpgradeUrl) {
                    this.storeUpgradeUrl = policy.StoreUpgradeUrl.trim();
                }
                if (policy?.ReleaseNotesUrl) {
                    this.releaseNotesUrl = policy.ReleaseNotesUrl.trim();
                }
            } catch {
                // Policy resolution failure falls back to existing configured policy.
            }
        }

        if (IsVersionBelowMinimum(this.currentVersion, this.minSupportedClientVersion)) {
            return this.transitionTo({
                status: 'store-upgrade-required',
                currentVersion: this.currentVersion,
                minSupportedClientVersion: this.minSupportedClientVersion,
                ...(this.releaseNotesUrl ? { releaseNotesUrl: this.releaseNotesUrl } : {}),
                lastCheckedAt: this.nowIso(),
                platform: 'mobile',
            });
        }

        if (this.snapshot.status === 'ready-to-apply') {
            return this.snapshot;
        }

        this.transitionTo({
            status: 'checking',
            currentVersion: this.currentVersion,
            ...(this.minSupportedClientVersion ? { minSupportedClientVersion: this.minSupportedClientVersion } : {}),
            ...(this.releaseNotesUrl ? { releaseNotesUrl: this.releaseNotesUrl } : {}),
            platform: 'mobile',
        });

        if (!this.expoUpdates.IsEnabled) {
            return this.transitionTo({
                status: 'idle',
                currentVersion: this.currentVersion,
                ...(this.minSupportedClientVersion ? { minSupportedClientVersion: this.minSupportedClientVersion } : {}),
                ...(this.releaseNotesUrl ? { releaseNotesUrl: this.releaseNotesUrl } : {}),
                lastCheckedAt: this.nowIso(),
                platform: 'mobile',
            });
        }

        let checkResult: Awaited<ReturnType<ExpoUpdatesClient['CheckForUpdateAsync']>>;
        try {
            checkResult = await this.expoUpdates.CheckForUpdateAsync();
        } catch (err) {
            const msg = extractErrorMessage(err as Error | string);
            return this.transitionTo({
                status: 'idle',
                currentVersion: this.currentVersion,
                ...(this.minSupportedClientVersion ? { minSupportedClientVersion: this.minSupportedClientVersion } : {}),
                lastCheckedAt: this.nowIso(),
                platform: 'mobile',
                error: this.buildError(classifyErrorCode(msg, 'check'), msg, true),
            });
        }

        const manifestMin = extractManifestMinSupportedVersion(checkResult.manifest);
        if (manifestMin) {
            this.minSupportedClientVersion = manifestMin;
        }
        if (IsVersionBelowMinimum(this.currentVersion, this.minSupportedClientVersion)) {
            return this.transitionTo({
                status: 'store-upgrade-required',
                currentVersion: this.currentVersion,
                minSupportedClientVersion: this.minSupportedClientVersion,
                ...(this.releaseNotesUrl ? { releaseNotesUrl: this.releaseNotesUrl } : {}),
                lastCheckedAt: this.nowIso(),
                platform: 'mobile',
            });
        }

        if (!checkResult.isAvailable && !checkResult.isRollBackToEmbedded) {
            return this.transitionTo({
                status: 'idle',
                currentVersion: this.currentVersion,
                ...(this.minSupportedClientVersion ? { minSupportedClientVersion: this.minSupportedClientVersion } : {}),
                ...(this.releaseNotesUrl ? { releaseNotesUrl: this.releaseNotesUrl } : {}),
                lastCheckedAt: this.nowIso(),
                platform: 'mobile',
            });
        }

        const targetVersion = extractManifestTargetVersion(checkResult.manifest);
        this.transitionTo({
            status: 'downloading',
            currentVersion: this.currentVersion,
            ...(targetVersion ? { targetVersion } : {}),
            ...(this.minSupportedClientVersion ? { minSupportedClientVersion: this.minSupportedClientVersion } : {}),
            ...(this.releaseNotesUrl ? { releaseNotesUrl: this.releaseNotesUrl } : {}),
            downloadProgress: MIN_UPDATE_DOWNLOAD_PROGRESS,
            platform: 'mobile',
        });

        try {
            const fetchResult = await this.expoUpdates.FetchUpdateAsync();
            const fetchedTarget = extractManifestTargetVersion(fetchResult.manifest) ?? targetVersion;
            if (!fetchResult.isNew && !fetchResult.isRollBackToEmbedded) {
                return this.transitionTo({
                    status: 'idle',
                    currentVersion: this.currentVersion,
                    ...(this.minSupportedClientVersion ? { minSupportedClientVersion: this.minSupportedClientVersion } : {}),
                    lastCheckedAt: this.nowIso(),
                    platform: 'mobile',
                });
            }

            return this.transitionTo({
                status: 'ready-to-apply',
                currentVersion: this.currentVersion,
                ...(fetchedTarget ? { targetVersion: fetchedTarget } : {}),
                ...(this.minSupportedClientVersion ? { minSupportedClientVersion: this.minSupportedClientVersion } : {}),
                ...(this.releaseNotesUrl ? { releaseNotesUrl: this.releaseNotesUrl } : {}),
                downloadProgress: MAX_UPDATE_DOWNLOAD_PROGRESS,
                lastCheckedAt: this.nowIso(),
                platform: 'mobile',
            });
        } catch (err) {
            const msg = extractErrorMessage(err as Error | string);
            return this.transitionTo({
                status: 'idle',
                currentVersion: this.currentVersion,
                ...(this.minSupportedClientVersion ? { minSupportedClientVersion: this.minSupportedClientVersion } : {}),
                lastCheckedAt: this.nowIso(),
                platform: 'mobile',
                error: this.buildError(classifyErrorCode(msg, 'download'), msg, true),
            });
        }
    }

    private buildError(code: UpdateErrorCode, message: string, recoverable: boolean): UpdateErrorDescriptor {
        return {
            code,
            message,
            recoverable,
            timestamp: this.nowIso(),
        };
    }

    private emitError(code: UpdateErrorCode, message: string, recoverable: boolean): void {
        const next: UpdateStateSnapshot = {
            ...this.snapshot,
            error: this.buildError(code, message, recoverable),
        };
        this.snapshot = next;
        for (const listener of this.listeners) {
            listener(next);
        }
    }

    private transitionTo(next: UpdateStateSnapshot): UpdateStateSnapshot {
        const validation = ValidateUpdateTransition(this.snapshot, next);
        if (!validation.valid) {
            throw new Error(`Invalid mobile update state transition: ${validation.errors.join(' ')}`);
        }
        this.snapshot = next;
        for (const listener of this.listeners) {
            listener(next);
        }
        return next;
    }
}
