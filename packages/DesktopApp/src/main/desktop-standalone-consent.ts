/**
 * @fileoverview Standalone opt-in desktop control consent dialog for DesktopApp `--url` launches.
 *
 * The bundled `app://mj-shell` renderer already hosts `mj-desktop-control-consent-modal`.
 * An external `--url` loads ordinary web MJ Explorer, which does not listen for the
 * `ControlConsentRequested` IPC event. This controller opens a separate sandboxed window on
 * `app://mj-shell/control-consent.html` reusing the exact same consent component. Closing
 * the window without approving always denies the lease fail-closed.
 */

import type { ControlLease } from '@memberjunction/ai-control-security-core';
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
import type { DesktopControlStateSnapshot } from '../control/desktop-control-contracts.js';
import { SerializeControlLease } from '../control/desktop-control-serializers.js';
import { IsBundledDesktopShellTarget } from './desktop-standalone-screen-picker.js';

const DEFAULT_CONSENT_WIDTH = 620; // Comfortable width for 2-column tier cards, duration pills, safeguards, and footer buttons without clipping
const DEFAULT_CONSENT_HEIGHT = 600; // Fits header, tier cards, duration pills, safeguards, and footer without vertical overflow
const BUNDLED_SHELL_ORIGIN = 'app://mj-shell';
const CONSENT_PATH = '/control-consent.html';

/** Bundled document the standalone consent dialog loads. Never an external http(s) URL. */
export const DEFAULT_CONTROL_CONSENT_SHELL_URL = 'app://mj-shell/control-consent.html';

/** Narrow surface the launch binding needs. Tests can substitute a fake. */
export interface StandaloneControlConsent {
    readonly Window: ElectronBrowserWindow | null;
    Present(lease: ControlLease): Promise<void>;
    SyncState(snapshot: DesktopControlStateSnapshot): void;
    Dispose(): void;
}

/** Dependencies for {@link DesktopStandaloneConsentController}. */
export interface DesktopStandaloneConsentControllerOptions {
    readonly WindowFactory: ElectronBrowserWindowFactory;
    readonly ScreenHost: ElectronScreenHost;
    readonly PreloadScriptPath: string;
    readonly DenyPending: (requestId: string, leaseId: string) => Promise<void> | void;
    readonly ConsentUrl?: string;
    /** Active brand display name used to title the standalone consent dialog. */
    readonly AppName?: string;
}

/** Routes desktop-control consent requests for bundled shells versus external `--url` shells. */
export interface ControlConsentLaunchBinding {
    HandleRequested(lease: ControlLease): void;
    SyncState(snapshot: DesktopControlStateSnapshot): void;
    Dispose(): void;
}

/** Options for {@link CreateControlConsentLaunchBinding}. */
export interface ControlConsentLaunchBindingOptions {
    readonly TargetUrl: string;
    readonly EmitRequested: (lease: ControlLease) => void;
    readonly StandaloneConsent?: StandaloneControlConsent | null;
}

/**
 * Bundled shells emit `ControlConsentRequested` directly to their inline modal.
 * External `--url` shells open the standalone consent window on `app://mj-shell/control-consent.html`
 * and still emit IPC so any observing window can stay in sync.
 */
export function CreateControlConsentLaunchBinding(
    options: ControlConsentLaunchBindingOptions
): ControlConsentLaunchBinding {
    const bundled = IsBundledDesktopShellTarget(options.TargetUrl);
    if (!bundled && !options.StandaloneConsent) {
        throw new DesktopSecurityError('External --url launches require a standalone desktop control consent dialog.');
    }
    return {
        HandleRequested: (lease) => {
            if (bundled) {
                options.EmitRequested(lease);
                return;
            }
            options.EmitRequested(lease);
            void options.StandaloneConsent?.Present(lease);
        },
        SyncState: (snapshot) => {
            if (!bundled) {
                options.StandaloneConsent?.SyncState(snapshot);
            }
        },
        Dispose: () => {
            options.StandaloneConsent?.Dispose();
        },
    };
}

/**
 * Manages the single standalone consent dialog window for external `--url` launches.
 * Closing the window while a request is still pending immediately denies that request.
 */
export class DesktopStandaloneConsentController implements StandaloneControlConsent {
    private readonly windowFactory: ElectronBrowserWindowFactory;
    private readonly screenHost: ElectronScreenHost;
    private readonly preloadScriptPath: string;
    private readonly denyPending: (requestId: string, leaseId: string) => Promise<void> | void;
    private readonly consentUrl: string;
    private readonly appName: string | null;

    private window: ElectronBrowserWindow | null = null;
    private pendingLease: { readonly RequestId: string; readonly LeaseId: string } | null = null;
    private closingByProgram = false;
    private disposed = false;

    public constructor(options: DesktopStandaloneConsentControllerOptions) {
        this.consentUrl = assertConsentShellUrl(options.ConsentUrl ?? DEFAULT_CONTROL_CONSENT_SHELL_URL);
        this.windowFactory = options.WindowFactory;
        this.screenHost = options.ScreenHost;
        this.preloadScriptPath = options.PreloadScriptPath;
        this.denyPending = options.DenyPending;
        this.appName = options.AppName?.trim() || null;
    }

    public get Window(): ElectronBrowserWindow | null {
        return this.window && !this.window.IsDestroyed() ? this.window : null;
    }

    public async Present(lease: ControlLease): Promise<void> {
        if (this.disposed || lease.Status !== 'pending') {
            return;
        }
        this.pendingLease = { RequestId: lease.RequestId, LeaseId: lease.LeaseId };
        const win = await this.ensureWindow();
        if (this.disposed || win.IsDestroyed()) {
            return;
        }
        win.Send(DESKTOP_IPC_CHANNELS.ControlConsentRequested, SerializeControlLease(lease));
        if (!win.IsVisible()) {
            win.Show();
        }
        win.Focus();
    }

    public SyncState(snapshot: DesktopControlStateSnapshot): void {
        if (snapshot.PendingLease) {
            this.pendingLease = {
                RequestId: snapshot.PendingLease.RequestId,
                LeaseId: snapshot.PendingLease.LeaseId,
            };
            return;
        }
        this.pendingLease = null;
        this.closeWindow();
    }

    public Dispose(): void {
        this.disposed = true;
        this.denyIfPending();
        this.closeWindow();
    }

    private async ensureWindow(): Promise<ElectronBrowserWindow> {
        if (this.window && !this.window.IsDestroyed()) {
            return this.window;
        }
        const win = this.windowFactory.CreateWindow(this.buildWindowOptions());
        this.window = win;
        win.On('closed', () => {
            if (this.window === win) {
                this.window = null;
            }
            if (!this.closingByProgram) {
                this.denyIfPending();
            }
        });
        await win.LoadURL(this.consentUrl);
        return win;
    }

    private closeWindow(): void {
        const win = this.window;
        if (!win || win.IsDestroyed()) {
            this.window = null;
            return;
        }
        this.closingByProgram = true;
        try {
            win.Close();
        } finally {
            this.closingByProgram = false;
            if (this.window === win) {
                this.window = null;
            }
        }
    }

    private denyIfPending(): void {
        const pending = this.pendingLease;
        if (!pending) {
            return;
        }
        this.pendingLease = null;
        void this.denyPending(pending.RequestId, pending.LeaseId);
    }

    private buildWindowOptions(): ElectronBrowserWindowOptions {
        const work = this.screenHost.GetPrimaryDisplay().WorkArea;
        const width = Math.min(DEFAULT_CONSENT_WIDTH, work.Width);
        const height = Math.min(DEFAULT_CONSENT_HEIGHT, work.Height);
        return {
            Title: this.appName ? `${this.appName} Desktop Control Request` : 'Desktop Control Request',
            X: Math.round(work.X + (work.Width - width) / 2),
            Y: Math.round(work.Y + (work.Height - height) / 2),
            Width: width,
            Height: height,
            MinWidth: Math.min(440, width),
            MinHeight: Math.min(480, height),
            Frame: true,
            AlwaysOnTop: true,
            AlwaysOnTopLevel: 'modal-panel',
            Resizable: true,
            Show: false,
            HasShadow: true,
            WebPreferences: BuildPreloadWebPreferences(this.preloadScriptPath),
        };
    }
}

function assertConsentShellUrl(rawUrl: string): string {
    let parsed: URL;
    try {
        parsed = new URL(rawUrl);
    } catch {
        throw new DesktopSecurityError('Desktop control consent URL must be app://mj-shell/control-consent.html.');
    }
    if (NormalizeShellOrigin(rawUrl) !== BUNDLED_SHELL_ORIGIN || parsed.pathname !== CONSENT_PATH) {
        throw new DesktopSecurityError('Desktop control consent URL must be app://mj-shell/control-consent.html.');
    }
    return `${BUNDLED_SHELL_ORIGIN}${CONSENT_PATH}`;
}
