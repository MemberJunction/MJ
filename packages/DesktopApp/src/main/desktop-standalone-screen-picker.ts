/**
 * @fileoverview Standalone screen-share picker for DesktopApp `--url` launches.
 *
 * The bundled `app://mj-shell` renderer already hosts `desktop-screen-picker-modal`.
 * An external `--url` loads ordinary web MJ Explorer, which does not listen for the
 * display-picker IPC event. This controller opens a separate sandboxed window on
 * `app://mj-shell/screen-picker.html` and still requires an explicit Share click.
 */

import type { JsonArray, JsonObject } from '@memberjunction/interactive-component-types';
import type {
    ElectronBrowserWindow,
    ElectronBrowserWindowFactory,
    ElectronBrowserWindowOptions,
    ElectronScreenHost,
} from '../contracts/electron-host.js';
import {
    BuildPreloadWebPreferences,
    DESKTOP_IPC_CHANNELS,
    DesktopSecurityError,
    NormalizeShellOrigin,
} from '../preload/desktop-preload-bridge.js';
import type {
    DesktopDisplayPickerDismissedPayload,
    DesktopDisplayPickerRequestPayload,
} from './desktop-media-permissions.js';

/** Default width of the standalone share picker, in logical pixels. */
const DEFAULT_SCREEN_PICKER_WIDTH = 720; // Two thumbnail columns plus padding, kept narrower than a typical shared display

/** Default height of the standalone share picker, in logical pixels. */
const DEFAULT_SCREEN_PICKER_HEIGHT = 560; // Screen group, window group, and Share/Cancel stay visible together

/** Bundled document the standalone picker loads. Never an external http(s) URL. */
export const DEFAULT_SCREEN_PICKER_SHELL_URL = 'app://mj-shell/screen-picker.html';

const SCREEN_PICKER_PATH = '/screen-picker.html';
const BUNDLED_SHELL_ORIGIN = 'app://mj-shell';
const NARROW_PRELOAD_SUFFIX = 'screen-picker-preload.cjs';

/** Narrow surface the launch binding needs. Tests can substitute a fake. */
export interface StandaloneScreenPicker {
    Present(request: DesktopDisplayPickerRequestPayload): Promise<void>;
    Dismiss(event: DesktopDisplayPickerDismissedPayload): void;
    Dispose(): void;
}

/** Dependencies for {@link DesktopStandaloneScreenPickerController}. */
export interface DesktopStandaloneScreenPickerControllerOptions {
    readonly WindowFactory: ElectronBrowserWindowFactory;
    readonly ScreenHost: ElectronScreenHost;
    readonly PreloadScriptPath: string;
    readonly CancelSelection: (requestId: string, reason: 'cancelled') => boolean;
    readonly PickerUrl?: string;
}

/** Routes display-picker events for bundled shells versus external `--url` shells. */
export interface DisplayPickerLaunchBinding {
    HandleRequested(request: DesktopDisplayPickerRequestPayload): void;
    HandleDismissed(event: DesktopDisplayPickerDismissedPayload): void;
    Dispose(): void;
}

/** Options for {@link CreateDisplayPickerLaunchBinding}. */
export interface DisplayPickerLaunchBindingOptions {
    readonly TargetUrl: string;
    readonly EmitRequested: (request: DesktopDisplayPickerRequestPayload) => void;
    readonly EmitDismissed: (event: DesktopDisplayPickerDismissedPayload) => void;
    readonly StandalonePicker?: StandaloneScreenPicker | null;
}

/**
 * True when `targetUrl` is the bundled `app://mj-shell` renderer (index, preview, or offline).
 * External `--url` values, including loopback HTTP, are not bundled.
 */
export function IsBundledDesktopShellTarget(targetUrl: string): boolean {
    try {
        return NormalizeShellOrigin(targetUrl) === BUNDLED_SHELL_ORIGIN;
    } catch {
        return false;
    }
}

/**
 * Bundled shells keep emitting picker IPC to the Angular modal.
 * External `--url` shells present the standalone window and do not focus the main window.
 * Dismissals still broadcast so any open shell UI can clear. External mode requires a picker.
 */
export function CreateDisplayPickerLaunchBinding(options: DisplayPickerLaunchBindingOptions): DisplayPickerLaunchBinding {
    const bundled = IsBundledDesktopShellTarget(options.TargetUrl);
    if (!bundled && !options.StandalonePicker) {
        throw new DesktopSecurityError('External --url desktop shells require a standalone screen picker controller.');
    }
    return {
        HandleRequested: (request) => {
            if (bundled) {
                options.EmitRequested(request);
                return;
            }
            void options.StandalonePicker?.Present(request);
        },
        HandleDismissed: (event) => {
            if (!bundled) {
                options.StandalonePicker?.Dismiss(event);
            }
            options.EmitDismissed(event);
        },
        Dispose: () => {
            options.StandalonePicker?.Dispose();
        },
    };
}

/**
 * Owns the modal picker window used when DesktopApp is launched with an external `--url`.
 * Share is never implicit: closing the window or pressing Escape cancels, and capture
 * starts only after the page invokes `MediaSelectDisplaySource`.
 */
export class DesktopStandaloneScreenPickerController implements StandaloneScreenPicker {
    private readonly windowFactory: ElectronBrowserWindowFactory;
    private readonly screenHost: ElectronScreenHost;
    private readonly preloadScriptPath: string;
    private readonly pickerUrl: string;
    private readonly cancelSelection: (requestId: string, reason: 'cancelled') => boolean;
    private window: ElectronBrowserWindow | null = null;
    private loadPromise: Promise<void> | null = null;
    private activeRequestId: string | null = null;
    private suppressCancelOnClose = false;
    private disposed = false;

    constructor(options: DesktopStandaloneScreenPickerControllerOptions) {
        const preload = options.PreloadScriptPath.trim();
        if (!preload.endsWith(NARROW_PRELOAD_SUFFIX)) {
            throw new DesktopSecurityError('Screen picker windows must use the narrow screen-picker preload.');
        }
        this.preloadScriptPath = preload;
        this.pickerUrl = assertStandalonePickerUrl(options.PickerUrl ?? DEFAULT_SCREEN_PICKER_SHELL_URL);
        this.windowFactory = options.WindowFactory;
        this.screenHost = options.ScreenHost;
        this.cancelSelection = options.CancelSelection;
    }

    /** Shows the picker for `request`. A newer request cancels the previous one first. */
    public async Present(request: DesktopDisplayPickerRequestPayload): Promise<void> {
        if (this.disposed) {
            return;
        }
        const previousId = this.activeRequestId;
        if (previousId && previousId !== request.RequestId) {
            this.activeRequestId = null;
            this.cancelSelection(previousId, 'cancelled');
        }
        this.activeRequestId = request.RequestId;
        this.suppressCancelOnClose = false;
        const win = await this.ensureWindow();
        if (!win || this.disposed || this.activeRequestId !== request.RequestId || win.IsDestroyed()) {
            return;
        }
        win.Send(DESKTOP_IPC_CHANNELS.MediaDisplayPickerRequested, serializePickerPayload(request));
        win.Show();
        win.Focus();
    }

    /**
     * Closes the picker when the main process already settled this request
     * (selected, cancelled, timed out, or disposed). Does not cancel again.
     */
    public Dismiss(event: DesktopDisplayPickerDismissedPayload): void {
        if (event.RequestId !== this.activeRequestId) {
            return;
        }
        this.suppressCancelOnClose = true;
        this.activeRequestId = null;
        this.closeWindow();
    }

    /** Idempotent. Cancels a still-open request, then closes the window. */
    public Dispose(): void {
        if (this.disposed) {
            return;
        }
        this.disposed = true;
        const requestId = this.activeRequestId;
        this.activeRequestId = null;
        this.suppressCancelOnClose = true;
        if (requestId) {
            this.cancelSelection(requestId, 'cancelled');
        }
        this.closeWindow();
    }

    private async ensureWindow(): Promise<ElectronBrowserWindow | null> {
        if (this.disposed) {
            return null;
        }
        const existing = this.window;
        if (existing && !existing.IsDestroyed()) {
            if (this.loadPromise) {
                await this.loadPromise;
            }
            if (!this.window || this.window.IsDestroyed() || this.disposed) {
                return null;
            }
            return this.window;
        }
        const win = this.windowFactory.CreateWindow(this.buildWindowOptions());
        this.window = win;
        win.On('closed', () => {
            if (this.window === win) {
                this.handleWindowClosed();
            }
        });
        const pendingLoad = win.LoadURL(this.pickerUrl);
        this.loadPromise = pendingLoad;
        try {
            await pendingLoad;
        } catch (err) {
            if (this.window === win) {
                this.window = null;
                this.loadPromise = null;
            }
            throw err;
        }
        if (this.disposed || win.IsDestroyed()) {
            return null;
        }
        return win;
    }

    private buildWindowOptions(): ElectronBrowserWindowOptions {
        const bounds = this.computeCenteredBounds();
        return {
            Title: 'Share your screen',
            Width: bounds.Width,
            Height: bounds.Height,
            X: bounds.X,
            Y: bounds.Y,
            MinWidth: bounds.Width,
            MinHeight: bounds.Height,
            Frame: true,
            AlwaysOnTop: true,
            AlwaysOnTopLevel: 'modal-panel',
            Resizable: true,
            Show: false,
            HasShadow: true,
            WebPreferences: BuildPreloadWebPreferences(this.preloadScriptPath),
        };
    }

    private computeCenteredBounds(): { X: number; Y: number; Width: number; Height: number } {
        const work = this.screenHost.GetPrimaryDisplay().WorkArea;
        const width = Math.min(DEFAULT_SCREEN_PICKER_WIDTH, work.Width);
        const height = Math.min(DEFAULT_SCREEN_PICKER_HEIGHT, work.Height);
        return {
            X: Math.round(work.X + (work.Width - width) / 2),
            Y: Math.round(work.Y + (work.Height - height) / 2),
            Width: width,
            Height: height,
        };
    }

    private handleWindowClosed(): void {
        this.window = null;
        this.loadPromise = null;
        if (this.suppressCancelOnClose) {
            this.suppressCancelOnClose = false;
            return;
        }
        const requestId = this.activeRequestId;
        this.activeRequestId = null;
        if (requestId) {
            this.cancelSelection(requestId, 'cancelled');
        }
    }

    private closeWindow(): void {
        const win = this.window;
        if (!win || win.IsDestroyed()) {
            this.window = null;
            return;
        }
        win.Close();
    }
}

function assertStandalonePickerUrl(rawUrl: string): string {
    let parsed: URL;
    try {
        parsed = new URL(rawUrl);
    } catch {
        throw new DesktopSecurityError('Screen picker URL is malformed.');
    }
    if (parsed.protocol !== 'app:' || parsed.hostname.toLowerCase() !== 'mj-shell') {
        throw new DesktopSecurityError('Screen picker URL must use app://mj-shell.');
    }
    if (parsed.username.length > 0 || parsed.password.length > 0) {
        throw new DesktopSecurityError('Screen picker URL must not include userinfo.');
    }
    if (parsed.pathname !== SCREEN_PICKER_PATH) {
        throw new DesktopSecurityError('Screen picker URL must be app://mj-shell/screen-picker.html.');
    }
    return `${parsed.protocol}//${parsed.host}${parsed.pathname}`;
}

function serializePickerPayload(request: DesktopDisplayPickerRequestPayload): JsonObject {
    const sources: JsonArray = [];
    for (const source of request.Sources) {
        const item: JsonObject = {
            Id: source.Id,
            Name: source.Name,
            Kind: source.Kind,
            ThumbnailDataUrl: source.ThumbnailDataUrl,
        };
        if (source.DisplayId !== undefined) {
            item.DisplayId = source.DisplayId;
        }
        if (source.AppIconDataUrl !== undefined) {
            item.AppIconDataUrl = source.AppIconDataUrl;
        }
        sources.push(item);
    }
    return {
        RequestId: request.RequestId,
        AudioRequested: request.AudioRequested,
        Sources: sources,
    };
}
