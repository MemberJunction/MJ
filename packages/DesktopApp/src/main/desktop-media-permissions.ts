/**
 * @fileoverview Origin-scoped Electron session media permission handlers, `desktopCapturer`
 * source sanitization & in-app picker coordinator, and OS-level TCC media permission helpers
 * (`systemPreferences.getMediaAccessStatus`, `askForMediaAccess`, `openSystemPreferences`).
 */

import { randomUUID } from 'node:crypto';
import type {
    DesktopCaptureSourceDescriptor,
    DesktopCaptureSourceKind,
    DesktopMediaAccessStatus,
    DesktopMediaPermissionKind,
    DesktopPlatform,
    DesktopSystemPreferencesPane,
    ElectronDesktopCapturerHost,
    ElectronDisplayMediaGrant,
    ElectronDisplayMediaRequestDetails,
    ElectronSessionPermissionRequest,
    ElectronSessionPermissionsHost,
    ElectronShellExternalHost,
    ElectronSystemPreferencesHost,
    RawDesktopCaptureSource,
} from '../contracts/electron-host.js';
import {
    ALLOWED_SHELL_ORIGINS,
    DesktopSecurityError,
    NormalizeShellOrigin,
} from '../preload/desktop-preload-bridge.js';

/** Explicit allowlist of browser/Electron permissions granted exclusively to trusted shell origins. */
export const ALLOWED_SESSION_MEDIA_PERMISSIONS: readonly string[] = Object.freeze([
    'media',
    'display-capture',
    'notifications',
    'audioCapture',
    'videoCapture',
]);

const ALLOWED_SESSION_PERMISSION_SET: ReadonlySet<string> = new Set(ALLOWED_SESSION_MEDIA_PERMISSIONS);

/** Default `desktopCapturer` thumbnail width in logical pixels. */
export const DEFAULT_CAPTURE_THUMBNAIL_WIDTH = 320; // 16:9 picker card thumbnail width in px

/** Default `desktopCapturer` thumbnail height in logical pixels. */
export const DEFAULT_CAPTURE_THUMBNAIL_HEIGHT = 180; // 16:9 picker card thumbnail height in px

/** Upper bound on sanitized source name length for safe UI rendering. */
const MAX_SOURCE_NAME_LENGTH = 120; // Truncates overly long browser tab/window titles in the screen picker UI

/** Upper bound on pending screen-picker request lifetime before fail-closed cancellation. */
export const DEFAULT_PICKER_REQUEST_TIMEOUT_MS = 120_000; // 2m failsafe timeout so an abandoned picker never hangs getDisplayMedia

/** Companion overlay window titles excluded from `desktopCapturer` lists so users never pick a transient HUD. */
export const DEFAULT_EXCLUDED_CAPTURE_WINDOW_TITLES: readonly string[] = Object.freeze([
    'MemberJunction Quick Chat & Voice',
    'MemberJunction Quick Summon',
    'MemberJunction Tray',
    'MemberJunction Companion',
    'MemberJunction Realtime Mini-Bar',
    'MemberJunction Desktop Control Indicator',
    'MemberJunction Desktop Control HUD',
    'MemberJunction Desktop Control Request',
    'Desktop Workspace Quick Chat & Voice',
    'Desktop Workspace Quick Summon',
    'Desktop Workspace Tray',
    'Desktop Workspace Companion',
    'Desktop Workspace Realtime Mini-Bar',
    'Desktop Workspace Desktop Control Indicator',
    'Desktop Workspace Desktop Control HUD',
    'Desktop Workspace Desktop Control Request',
    'Share your screen',
    'Desktop Control Request',
]);

/** Builds the transient overlay exclusion list dynamically for the active white-label brand name. */
export function BuildExcludedCaptureWindowTitles(appName?: string): readonly string[] {
    const trimmed = typeof appName === 'string' ? appName.trim() : '';
    if (!trimmed) {
        return DEFAULT_EXCLUDED_CAPTURE_WINDOW_TITLES;
    }
    const titles = new Set<string>(DEFAULT_EXCLUDED_CAPTURE_WINDOW_TITLES);
    titles.add(`${trimmed} Quick Chat & Voice`);
    titles.add(`${trimmed} Quick Summon`);
    titles.add(`${trimmed} Tray`);
    titles.add(`${trimmed} Companion`);
    titles.add(`${trimmed} Realtime Mini-Bar`);
    titles.add(`${trimmed} Desktop Control Indicator`);
    titles.add(`${trimmed} Desktop Control HUD`);
    titles.add(`${trimmed} Desktop Control Request`);
    return Object.freeze(Array.from(titles));
}

/** Snapshot of OS-level media permission states across microphone, camera, and screen recording. */
export interface DesktopAllMediaPermissionsSnapshot {
    readonly Platform: DesktopPlatform;
    readonly Microphone: DesktopMediaAccessStatus;
    readonly Camera: DesktopMediaAccessStatus;
    readonly Screen: DesktopMediaAccessStatus;
}

/** Pending display-media selection payload pushed to the trusted renderer picker UI. */
export interface DesktopDisplayPickerRequestPayload {
    readonly RequestId: string;
    readonly AudioRequested: boolean;
    readonly Sources: readonly DesktopCaptureSourceDescriptor[];
}

/** Reason why a pending display-media picker request was dismissed. */
export type DesktopDisplayPickerDismissReason = 'selected' | 'cancelled' | 'timeout' | 'disposed';

/** Event emitted whenever a display-media picker request settles so every window clears stale overlays. */
export interface DesktopDisplayPickerDismissedPayload {
    readonly RequestId: string;
    readonly Reason: DesktopDisplayPickerDismissReason;
}

/** Options controlling {@link SanitizeDesktopCapturerSources}. */
export interface SanitizeCaptureSourcesOptions {
    readonly ExcludedWindowTitles?: readonly string[];
    readonly IncludeEmptyThumbnails?: boolean;
}

/** Dependency bundle configuring {@link DesktopMediaPermissionsManager}. */
export interface DesktopMediaPermissionsManagerOptions {
    readonly Platform: DesktopPlatform;
    readonly AllowedOrigins?: ReadonlySet<string>;
    readonly SessionPermissionsHost?: ElectronSessionPermissionsHost;
    readonly DesktopCapturerHost?: ElectronDesktopCapturerHost;
    readonly SystemPreferencesHost?: ElectronSystemPreferencesHost;
    readonly ShellExternalHost?: ElectronShellExternalHost;
    readonly ExcludedWindowTitles?: readonly string[];
    readonly PickerTimeoutMs?: number;
    readonly OnDisplayPickerRequested?: (request: DesktopDisplayPickerRequestPayload) => void;
    readonly OnDisplayPickerDismissed?: (event: DesktopDisplayPickerDismissedPayload) => void;
    readonly OnDisplaySourceSelected?: (source: RawDesktopCaptureSource) => void;
}

interface PendingDisplayPickerEntry {
    readonly RequestId: string;
    readonly AudioRequested: boolean;
    readonly RawSourcesById: ReadonlyMap<string, RawDesktopCaptureSource>;
    readonly Respond: (grant: ElectronDisplayMediaGrant) => void;
    readonly Timer?: ReturnType<typeof setTimeout>;
}

/**
 * Evaluates whether an incoming `session.setPermissionRequestHandler` or
 * `setPermissionCheckHandler` call originates from a trusted desktop shell origin and requests
 * an allowlisted media/notification permission. Fails closed on opaque or unknown origins.
 */
export function EvaluateSessionPermission(
    request: ElectronSessionPermissionRequest,
    allowedOrigins: ReadonlySet<string> = ALLOWED_SHELL_ORIGINS
): boolean {
    if (
        !request ||
        request.IsMainFrame === false ||
        typeof request.Permission !== 'string' ||
        !ALLOWED_SESSION_PERMISSION_SET.has(request.Permission)
    ) {
        return false;
    }
    const normalizedOrigin = tryNormalizeTrustedOrigin(request.Origin);
    if (!normalizedOrigin) {
        return false;
    }
    return allowedOrigins.has(normalizedOrigin);
}

/**
 * Classifies a raw `desktopCapturer` source ID (`screen:*` vs `window:*`) and rejects unknown schemes.
 */
export function ClassifyDesktopCaptureSourceKind(sourceId: string): DesktopCaptureSourceKind | null {
    const normalized = sourceId.trim().toLowerCase();
    if (normalized.startsWith('screen:')) {
        return 'screen';
    }
    if (normalized.startsWith('window:')) {
        return 'window';
    }
    return null;
}

/**
 * Validates that a thumbnail or app-icon string is strictly an inline `data:image/` URI
 * (`png`, `jpeg`, `webp`, or `gif`), stripping any non-image or script-capable URI.
 */
export function SanitizeCaptureImageDataUrl(rawUrl: string | undefined): string {
    if (typeof rawUrl !== 'string') {
        return '';
    }
    const trimmed = rawUrl.trim();
    if (/^data:image\/(?:png|jpeg|jpg|webp|gif);base64,[A-Za-z0-9+/=]+$/i.test(trimmed)) {
        return trimmed;
    }
    return '';
}

/**
 * Sanitizes, filters, and orders raw Electron `desktopCapturer` sources for safe display in the
 * in-app screen/window picker UI. Excludes malformed IDs, transient MJ companion overlay windows,
 * and untrusted image URIs, ordering screens before windows alphabetically.
 */
export function SanitizeDesktopCapturerSources(
    rawSources: readonly RawDesktopCaptureSource[],
    options: SanitizeCaptureSourcesOptions = {}
): DesktopCaptureSourceDescriptor[] {
    const excludedTitles = new Set(
        (options.ExcludedWindowTitles ?? DEFAULT_EXCLUDED_CAPTURE_WINDOW_TITLES).map((t) => t.trim().toLowerCase())
    );
    const seenIds = new Set<string>();
    const sanitized: DesktopCaptureSourceDescriptor[] = [];

    for (const raw of rawSources) {
        const descriptor = sanitizeSingleCaptureSource(raw, excludedTitles, seenIds, options.IncludeEmptyThumbnails ?? true);
        if (descriptor) {
            seenIds.add(descriptor.Id);
            sanitized.push(descriptor);
        }
    }

    return sanitized.sort(compareCaptureSourceDescriptors);
}

/**
 * Resolves the OS settings deep-link URI for a given privacy pane on macOS, Windows, or Linux.
 * Returns `null` when the OS does not expose a standard deep-link URI for that pane.
 */
export function ResolveSystemPreferencesUrl(
    platform: DesktopPlatform,
    pane: DesktopSystemPreferencesPane
): string | null {
    if (platform === 'darwin') {
        switch (pane) {
            case 'screen':
                return 'x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture';
            case 'accessibility':
                return 'x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility';
            case 'microphone':
                return 'x-apple.systempreferences:com.apple.preference.security?Privacy_Microphone';
            case 'camera':
                return 'x-apple.systempreferences:com.apple.preference.security?Privacy_Camera';
            case 'notifications':
                return 'x-apple.systempreferences:com.apple.Notifications-Settings.extension';
        }
    }
    if (platform === 'win32') {
        switch (pane) {
            case 'microphone':
                return 'ms-settings:privacy-microphone';
            case 'camera':
                return 'ms-settings:privacy-webcam';
            case 'screen':
                return 'ms-settings:privacy-graphicscaptureprogrammatic';
            case 'accessibility':
                return 'ms-settings:easeofaccess';
            case 'notifications':
                return 'ms-settings:notifications';
        }
    }
    return null;
}

/**
 * Coordinates Electron session media permissions, origin-scoped `setDisplayMediaRequestHandler`
 * backed by `desktopCapturer` + an explicit user picker flow (never silently capturing an arbitrary
 * screen), and macOS TCC media permission inspection/prompting.
 */
export class DesktopMediaPermissionsManager {
    private readonly platform: DesktopPlatform;
    private readonly allowedOrigins: ReadonlySet<string>;
    private readonly sessionPermissionsHost?: ElectronSessionPermissionsHost;
    private readonly desktopCapturerHost?: ElectronDesktopCapturerHost;
    private readonly systemPreferencesHost?: ElectronSystemPreferencesHost;
    private readonly shellExternalHost?: ElectronShellExternalHost;
    private readonly excludedWindowTitles: readonly string[];
    private readonly pickerTimeoutMs: number;
    private readonly onDisplayPickerRequested?: (request: DesktopDisplayPickerRequestPayload) => void;
    private readonly onDisplayPickerDismissed?: (event: DesktopDisplayPickerDismissedPayload) => void;
    private readonly onDisplaySourceSelected?: (source: RawDesktopCaptureSource) => void;

    private readonly pendingPickers = new Map<string, PendingDisplayPickerEntry>();
    private installed = false;

    constructor(options: DesktopMediaPermissionsManagerOptions) {
        this.platform = options.Platform;
        this.allowedOrigins = options.AllowedOrigins ?? ALLOWED_SHELL_ORIGINS;
        this.sessionPermissionsHost = options.SessionPermissionsHost;
        this.desktopCapturerHost = options.DesktopCapturerHost;
        this.systemPreferencesHost = options.SystemPreferencesHost;
        this.shellExternalHost = options.ShellExternalHost;
        this.excludedWindowTitles = options.ExcludedWindowTitles ?? DEFAULT_EXCLUDED_CAPTURE_WINDOW_TITLES;
        this.pickerTimeoutMs = options.PickerTimeoutMs ?? DEFAULT_PICKER_REQUEST_TIMEOUT_MS;
        this.onDisplayPickerRequested = options.OnDisplayPickerRequested;
        this.onDisplayPickerDismissed = options.OnDisplayPickerDismissed;
        this.onDisplaySourceSelected = options.OnDisplaySourceSelected;
    }

    /** Returns `true` after {@link InstallSessionHandlers} has wired session handlers. */
    public get IsInstalled(): boolean {
        return this.installed;
    }

    /** Number of currently open in-app screen/window picker requests awaiting user selection. */
    public get PendingPickerCount(): number {
        return this.pendingPickers.size;
    }

    /**
     * Installs strict origin-scoped `setPermissionRequestHandler`, `setPermissionCheckHandler`,
     * and `setDisplayMediaRequestHandler` callbacks on Electron's `session.defaultSession`.
     */
    public InstallSessionHandlers(): void {
        if (!this.sessionPermissionsHost || this.installed) {
            return;
        }
        this.sessionPermissionsHost.SetPermissionRequestHandler((request) =>
            EvaluateSessionPermission(request, this.allowedOrigins)
        );
        this.sessionPermissionsHost.SetPermissionCheckHandler((request) =>
            EvaluateSessionPermission(request, this.allowedOrigins)
        );
        this.sessionPermissionsHost.SetDisplayMediaRequestHandler((request, respond) =>
            this.handleDisplayMediaRequest(request, respond)
        );
        this.installed = true;
    }

    /** Inspects OS-level media access status for `microphone`, `camera`, or `screen`. */
    public GetMediaAccessStatus(kind: DesktopMediaPermissionKind): DesktopMediaAccessStatus {
        if (this.systemPreferencesHost) {
            return this.systemPreferencesHost.GetMediaAccessStatus(kind);
        }
        return this.platform === 'darwin' ? 'unknown' : 'granted';
    }

    /** Returns a combined OS media permission snapshot for microphone, camera, and screen recording. */
    public GetAllMediaPermissions(): DesktopAllMediaPermissionsSnapshot {
        return {
            Platform: this.platform,
            Microphone: this.GetMediaAccessStatus('microphone'),
            Camera: this.GetMediaAccessStatus('camera'),
            Screen: this.GetMediaAccessStatus('screen'),
        };
    }

    /** Prompts the OS for `microphone` or `camera` permission via `systemPreferences.askForMediaAccess`. */
    public async AskForMediaAccess(kind: 'microphone' | 'camera'): Promise<boolean> {
        if (this.systemPreferencesHost) {
            return this.systemPreferencesHost.AskForMediaAccess(kind);
        }
        return this.platform !== 'darwin';
    }

    /** Opens the relevant OS privacy settings pane (`screen`, `accessibility`, `microphone`, `camera`). */
    public async OpenSystemPreferences(pane: DesktopSystemPreferencesPane): Promise<boolean> {
        const settingsUrl = ResolveSystemPreferencesUrl(this.platform, pane);
        if (!settingsUrl || !this.shellExternalHost) {
            return false;
        }
        return this.shellExternalHost.OpenExternal(settingsUrl);
    }

    /** Enumerates and sanitizes currently available screens and windows from `desktopCapturer`. */
    public async ListDisplaySources(): Promise<readonly DesktopCaptureSourceDescriptor[]> {
        if (!this.desktopCapturerHost) {
            return [];
        }
        try {
            const rawSources = await this.fetchRawSources();
            this.warnWhenCaptureSourcesUnavailable(null, rawSources.length);
            return SanitizeDesktopCapturerSources(rawSources, {
                ExcludedWindowTitles: this.excludedWindowTitles,
            });
        } catch (err) {
            // macOS throws "Failed to get sources." from desktopCapturer when Screen Recording TCC is ungranted.
            this.warnWhenCaptureSourcesUnavailable(
                err instanceof Error ? err : { message: 'desktopCapturer.getSources failed' },
                0
            );
            return [];
        }
    }

    /**
     * Resolves a pending display-media picker request with the user's explicitly chosen `sourceId`.
     * Rejects unknown request IDs or tampered source IDs fail-closed.
     */
    public ResolveDisplaySelection(
        requestId: string,
        sourceId: string,
        includeAudio: boolean = false
    ): boolean {
        const entry = this.pendingPickers.get(requestId);
        if (!entry) {
            throw new DesktopSecurityError(`Unknown or expired display picker request "${requestId}".`);
        }
        const rawSource = entry.RawSourcesById.get(sourceId);
        if (!rawSource) {
            throw new DesktopSecurityError(
                `Display source "${sourceId}" was not offered in picker request "${requestId}".`
            );
        }
        this.deletePendingPicker(requestId);
        this.onDisplaySourceSelected?.(rawSource);
        const shouldIncludeAudio = includeAudio && entry.AudioRequested && this.supportsLoopbackAudio();
        entry.Respond({
            Video: rawSource.RawSourceHandle,
            ...(shouldIncludeAudio ? { Audio: 'loopback' } : {}),
        });
        this.onDisplayPickerDismissed?.({ RequestId: requestId, Reason: 'selected' });
        return true;
    }

    /** Cancels a pending display-media picker request without granting any capture stream. */
    public CancelDisplaySelection(
        requestId: string,
        reason: DesktopDisplayPickerDismissReason = 'cancelled'
    ): boolean {
        const entry = this.pendingPickers.get(requestId);
        if (!entry) {
            return false;
        }
        this.deletePendingPicker(requestId);
        entry.Respond({});
        this.onDisplayPickerDismissed?.({ RequestId: requestId, Reason: reason });
        return true;
    }

    /** Cancels all pending picker requests and detaches session handlers cleanly. */
    public Dispose(): void {
        for (const [requestId, entry] of Array.from(this.pendingPickers.entries())) {
            this.deletePendingPicker(requestId);
            entry.Respond({});
            this.onDisplayPickerDismissed?.({ RequestId: requestId, Reason: 'disposed' });
        }
        if (this.installed && this.sessionPermissionsHost) {
            this.sessionPermissionsHost.SetPermissionRequestHandler(null);
            this.sessionPermissionsHost.SetPermissionCheckHandler(null);
            this.sessionPermissionsHost.SetDisplayMediaRequestHandler(null);
            this.installed = false;
        }
    }

    private async handleDisplayMediaRequest(
        request: ElectronDisplayMediaRequestDetails,
        respond: (grant: ElectronDisplayMediaGrant) => void
    ): Promise<void> {
        const normalizedOrigin = request.IsMainFrame === false ? null : tryNormalizeTrustedOrigin(request.Origin);
        if (!normalizedOrigin || !this.allowedOrigins.has(normalizedOrigin) || !this.desktopCapturerHost) {
            respond({});
            return;
        }

        let rawSources: readonly RawDesktopCaptureSource[];
        try {
            rawSources = await this.fetchRawSources();
        } catch (err) {
            this.warnWhenCaptureSourcesUnavailable(
                err instanceof Error ? err : { message: 'desktopCapturer.getSources failed' },
                0
            );
            respond({});
            return;
        }

        const sanitized = SanitizeDesktopCapturerSources(rawSources, {
            ExcludedWindowTitles: this.excludedWindowTitles,
        });
        if (sanitized.length === 0 || !this.onDisplayPickerRequested) {
            // Never silently capture an arbitrary screen without an explicit user picker choice.
            if (sanitized.length === 0) {
                this.warnWhenCaptureSourcesUnavailable(null, rawSources.length);
            }
            respond({});
            return;
        }

        const rawById = new Map<string, RawDesktopCaptureSource>();
        for (const raw of rawSources) {
            rawById.set(raw.Id.trim(), raw);
        }

        const requestId = randomUUID();
        const timer =
            this.pickerTimeoutMs > 0
                ? setTimeout(() => {
                      this.CancelDisplaySelection(requestId, 'timeout');
                  }, this.pickerTimeoutMs)
                : undefined;

        this.pendingPickers.set(requestId, {
            RequestId: requestId,
            AudioRequested: request.AudioRequested,
            RawSourcesById: rawById,
            Respond: respond,
            Timer: timer,
        });

        this.onDisplayPickerRequested({
            RequestId: requestId,
            AudioRequested: request.AudioRequested,
            Sources: sanitized,
        });
    }

    private async fetchRawSources(): Promise<readonly RawDesktopCaptureSource[]> {
        if (!this.desktopCapturerHost) {
            return [];
        }
        return this.desktopCapturerHost.GetSources({
            Types: ['screen', 'window'],
            ThumbnailSize: {
                Width: DEFAULT_CAPTURE_THUMBNAIL_WIDTH,
                Height: DEFAULT_CAPTURE_THUMBNAIL_HEIGHT,
            },
            FetchWindowIcons: true,
        });
    }

    private deletePendingPicker(requestId: string): void {
        const entry = this.pendingPickers.get(requestId);
        if (entry?.Timer !== undefined) {
            clearTimeout(entry.Timer);
        }
        this.pendingPickers.delete(requestId);
    }

    private supportsLoopbackAudio(): boolean {
        return this.platform === 'win32' || this.platform === 'darwin';
    }

    /**
     * Surfaces Screen Recording failures that used to return an empty list with no log.
     * A granted empty enumeration (no matching windows after filtering) stays quiet.
     */
    private warnWhenCaptureSourcesUnavailable(error: { readonly message: string } | null, sourceCount: number): void {
        const screenStatus = this.GetMediaAccessStatus('screen');
        const permissionBlocked =
            this.platform === 'darwin' &&
            (screenStatus === 'denied' || screenStatus === 'restricted' || screenStatus === 'not-determined');
        if (error === null && !(permissionBlocked && sourceCount === 0)) {
            return;
        }
        const detail = error === null ? 'desktopCapturer returned no sources' : error.message;
        if (permissionBlocked) {
            console.warn(
                `[DesktopMedia] Screen capture is unavailable (${detail}). macOS Screen Recording permission is "${screenStatus}". Open System Settings > Privacy & Security > Screen Recording, enable this application, then try Share Screen again.`
            );
            return;
        }
        console.warn(`[DesktopMedia] Screen capture source enumeration failed: ${detail}`);
    }
}

function tryNormalizeTrustedOrigin(rawOrigin: string | undefined): string | null {
    if (typeof rawOrigin !== 'string' || rawOrigin.trim().length === 0) {
        return null;
    }
    try {
        return NormalizeShellOrigin(rawOrigin);
    } catch {
        return null;
    }
}

function sanitizeSingleCaptureSource(
    raw: RawDesktopCaptureSource,
    excludedTitles: ReadonlySet<string>,
    seenIds: ReadonlySet<string>,
    includeEmptyThumbnails: boolean
): DesktopCaptureSourceDescriptor | null {
    const id = typeof raw.Id === 'string' ? raw.Id.trim() : '';
    if (!id || seenIds.has(id)) {
        return null;
    }
    const kind = ClassifyDesktopCaptureSourceKind(id);
    if (!kind) {
        return null;
    }
    const rawName = typeof raw.Name === 'string' ? raw.Name.replace(/[\r\n\t]+/g, ' ').trim() : '';
    if (!rawName) {
        return null;
    }
    if (kind === 'window' && excludedTitles.has(rawName.toLowerCase())) {
        return null;
    }
    const boundedName =
        rawName.length > MAX_SOURCE_NAME_LENGTH
            ? `${rawName.slice(0, MAX_SOURCE_NAME_LENGTH - 1)}…`
            : rawName;

    const thumbnailDataUrl = SanitizeCaptureImageDataUrl(raw.ThumbnailDataUrl);
    if (!includeEmptyThumbnails && !thumbnailDataUrl) {
        return null;
    }
    const appIconDataUrl = SanitizeCaptureImageDataUrl(raw.AppIconDataUrl);
    const displayId = typeof raw.DisplayId === 'string' && raw.DisplayId.trim().length > 0
        ? raw.DisplayId.trim()
        : undefined;

    return {
        Id: id,
        Name: boundedName,
        Kind: kind,
        ...(displayId ? { DisplayId: displayId } : {}),
        ThumbnailDataUrl: thumbnailDataUrl,
        ...(appIconDataUrl ? { AppIconDataUrl: appIconDataUrl } : {}),
    };
}

function compareCaptureSourceDescriptors(
    a: DesktopCaptureSourceDescriptor,
    b: DesktopCaptureSourceDescriptor
): number {
    if (a.Kind !== b.Kind) {
        return a.Kind === 'screen' ? -1 : 1;
    }
    return a.Name.localeCompare(b.Name);
}
