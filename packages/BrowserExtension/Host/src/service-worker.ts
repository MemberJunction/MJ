/**
 * @fileoverview Manifest V3 Service Worker Runtime (`service-worker.ts`) for the
 * MemberJunction Browser Extension.
 *
 * Responsibilities:
 * 1. Configures `chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true })`.
 * 2. Handles `externally_connectable` messages (`MJ_EXT_PING`, `MJ_EXT_SESSION_HANDOFF`,
 *    `MJ_EXT_START_SHARED_DAEMON`, `MJ_EXT_LAUNCH_PLAYBOOK`) from MJ Central / MJ Explorer.
 * 3. Manages the Offscreen Audio Document (`offscreen.html`) for Topology A 0ms zero-blip
 *    voice continuity across tab navigations.
 * 4. Provides `ChromeDebuggerServiceWorkerTransport` (`IChromeDebuggerTransport`) for Mode 2
 *    (`'debugger-cdp'`) and Mode 3 (`'auto'`) with on-demand `chrome.permissions.request({ permissions: ['debugger'] })`.
 */

import { BaseSingleton } from '@memberjunction/global';
import {
    type ExtensionBrandProfile,
    type ExtensionRunPrivacyMode,
    ExtensionSessionHandoffAck,
    ExtensionSessionHandoffCoordinator,
    ExtensionSessionHandoffPayload,
    IChromeDebuggerTransport,
} from '@memberjunction/browser-extension-core';
import { ExtensionOffscreenAudioDaemon } from './offscreen-audio.js';
import { WebExtensionBrowserBridge } from './web-extension-bridge.js';

/**
 * External message sent by MJ Central / MJ Explorer over `chrome.runtime.sendMessage(extensionId, msg)`.
 */
export interface ServiceWorkerExternalMessage {
    /** Message discriminator. */
    Type:
        | 'MJ_EXT_PING'
        | 'MJ_EXT_SESSION_HANDOFF'
        | 'MJ_EXT_START_SHARED_DAEMON'
        | 'MJ_EXT_LAUNCH_PLAYBOOK';
    /** Optional session handoff payload. */
    Payload?: ExtensionSessionHandoffPayload;
}

/**
 * Production `IChromeDebuggerTransport` backed by `chrome.debugger` (CDP 1.3) and
 * on-demand `chrome.permissions.request({ permissions: ['debugger'] })`.
 */
export class ChromeDebuggerServiceWorkerTransport implements IChromeDebuggerTransport {
    private readonly attachedTabs = new Set<number>();

    /**
     * Request optional `"debugger"` permission if not already granted and attach CDP 1.3 to `tabId`.
     */
    public async Attach(tabId: number): Promise<void> {
        if (this.attachedTabs.has(tabId)) {
            return;
        }
        const chromeObj = this.getChromeApi();
        if (chromeObj?.permissions?.contains && chromeObj.permissions.request) {
            const hasPerm = await chromeObj.permissions.contains({ permissions: ['debugger'] });
            if (!hasPerm) {
                // raw-pool-ok: Chrome MV3 permissions.request() API, not an mssql pool
                const granted = await chromeObj.permissions.request({ permissions: ['debugger'] });
                if (!granted) {
                    throw new Error('User declined optional "debugger" permission for Mode 2 CDP Power Mode.');
                }
            }
        }
        if (chromeObj?.debugger?.attach) {
            await chromeObj.debugger.attach({ tabId }, '1.3');
        }
        this.attachedTabs.add(tabId);
    }

    /**
     * Detach CDP 1.3 from `tabId`.
     */
    public async Detach(tabId: number): Promise<void> {
        if (!this.attachedTabs.has(tabId)) {
            return;
        }
        const chromeObj = this.getChromeApi();
        if (chromeObj?.debugger?.detach) {
            try {
                await chromeObj.debugger.detach({ tabId });
            } catch {
                // Ignore if tab closed or already detached
            }
        }
        this.attachedTabs.delete(tabId);
    }

    /**
     * Check whether `tabId` currently has CDP 1.3 attached.
     */
    public IsAttached(tabId: number): boolean {
        return this.attachedTabs.has(tabId);
    }

    /**
     * Send a CDP 1.3 command to `tabId`.
     */
    public async SendCommand<TResult = Record<string, unknown>>(
        tabId: number,
        method: string,
        params?: Record<string, unknown>
    ): Promise<TResult> {
        const chromeObj = this.getChromeApi();
        if (!chromeObj?.debugger?.sendCommand) {
            throw new Error('chrome.debugger.sendCommand is not available in this context.');
        }
        return chromeObj.debugger.sendCommand({ tabId }, method, params) as Promise<TResult>;
    }

    private getChromeApi():
        | {
              permissions?: {
                  contains?: (p: { permissions: string[] }) => Promise<boolean>;
                  request?: (p: { permissions: string[] }) => Promise<boolean>;
              };
              debugger?: {
                  attach?: (target: { tabId: number }, version: string) => Promise<void>;
                  detach?: (target: { tabId: number }) => Promise<void>;
                  sendCommand?: (
                      target: { tabId: number },
                      method: string,
                      params?: Record<string, unknown>
                  ) => Promise<unknown>;
              };
          }
        | undefined {
        const globalObj = globalThis as Record<string, unknown>;
        return globalObj['chrome'] as ReturnType<ChromeDebuggerServiceWorkerTransport['getChromeApi']>;
    }
}

/**
 * Manifest V3 Service Worker runtime singleton coordinating Side Panel opening,
 * `externally_connectable` session handoffs, Offscreen Audio lifecycle, and CDP debugger transport.
 */
export class ExtensionServiceWorkerRuntime extends BaseSingleton<ExtensionServiceWorkerRuntime> {
    public readonly DebuggerTransport = new ChromeDebuggerServiceWorkerTransport();
    private brandSlug = '';
    private version = '';
    private runPrivacyMode: ExtensionRunPrivacyMode = 'EphemeralPayload';
    private externalHandoffSeq = 0;

    protected constructor() {
        super();
        this.HydrateFromBrandConfig();
    }

    /**
     * Singleton instance of `ExtensionServiceWorkerRuntime`.
     */
    public static get Instance(): ExtensionServiceWorkerRuntime {
        return super.getInstance<ExtensionServiceWorkerRuntime>();
    }

    /**
     * Hydrates brand slug, version, and privacy mode from `brand-config.js`
     * (`globalThis.__MJ_EXTENSION_BRAND_PROFILE__`) and/or `chrome.runtime.getManifest()`.
     */
    public HydrateFromBrandConfig(brandConfig?: Partial<ExtensionBrandProfile>): void {
        const globalObj = globalThis as Record<string, unknown>;
        const globalProfile = globalObj['__MJ_EXTENSION_BRAND_PROFILE__'] as
            | Partial<ExtensionBrandProfile>
            | undefined;
        const source = brandConfig ?? globalProfile;

        if (source?.BrandSlug) {
            this.brandSlug = source.BrandSlug;
        }
        if (source?.Version) {
            this.version = source.Version;
        }
        if (source?.RunPrivacyMode) {
            this.runPrivacyMode = source.RunPrivacyMode;
        }

        const chromeObj = globalObj['chrome'] as
            | { runtime?: { getManifest?: () => { version?: string; short_name?: string } } }
            | undefined;
        const manifest = chromeObj?.runtime?.getManifest?.();
        if (!this.version && manifest?.version) {
            this.version = manifest.version;
        }
        if (!this.brandSlug && manifest?.short_name) {
            this.brandSlug = manifest.short_name.toLowerCase().replace(/[^a-z0-9-]+/g, '-');
        }
    }

    /**
     * Configure brand metadata (hydrating from `brand-config.js` when omitted) and register Chrome Service Worker listeners.
     */
    public Initialize(config?: {
        BrandSlug?: string;
        Version?: string;
        RunPrivacyMode?: ExtensionRunPrivacyMode;
        BrandConfig?: Partial<ExtensionBrandProfile>;
    }): void {
        this.HydrateFromBrandConfig(config?.BrandConfig);
        if (config?.BrandSlug) {
            this.brandSlug = config.BrandSlug;
        }
        if (config?.Version) {
            this.version = config.Version;
        }
        if (config?.RunPrivacyMode) {
            this.runPrivacyMode = config.RunPrivacyMode;
        }
        this.externalHandoffSeq += 1;

        const coordinator = ExtensionSessionHandoffCoordinator.Instance;
        coordinator.Configure({
            ExtensionVersion: this.version,
            BrandSlug: this.brandSlug,
            DefaultRunPrivacyMode: this.runPrivacyMode,
            SidePanelOpener: {
                OpenSidePanel: async (windowId?: number) => this.openBrowserSidePanel(windowId),
                ResumeSessionWithContinuity: async (payload) => ({
                    NewSessionID: `${payload.SessionID}-resumed`,
                }),
            },
        });

        this.configureSidePanelBehavior();
    }

    /**
     * Handle an incoming `externally_connectable` message from MJ Central or MJ Explorer.
     */
    public async HandleExternalMessage(
        message: ServiceWorkerExternalMessage
    ): Promise<
        | {
              Installed: true;
              Version: string;
              BrandSlug: string;
              ActiveTopology: string;
          }
        | ExtensionSessionHandoffAck
    > {
        const coordinator = ExtensionSessionHandoffCoordinator.Instance;

        if (message.Type === 'MJ_EXT_PING') {
            return {
                Installed: true,
                Version: this.version,
                BrandSlug: this.brandSlug,
                ActiveTopology: coordinator.CurrentState.Topology,
            };
        }

        const payload = message.Payload;
        if (!payload) {
            return {
                Accepted: false,
                ActiveTopology: 'topology-a-shared-daemon',
                ZeroBlipGuaranteed: false,
                ExtensionVersion: this.version,
                BrandSlug: this.brandSlug,
                ErrorMessage: 'Missing ExtensionSessionHandoffPayload in external message.',
            };
        }

        const resolvedPrivacyMode = payload.RunPrivacyMode ?? this.runPrivacyMode;
        const normalizedPayload = {
            ...payload,
            RunPrivacyMode: resolvedPrivacyMode,
        };

        const handoffSeq = ++this.externalHandoffSeq;
        const coordinatorGeneration = coordinator.ReserveHandoffGeneration();
        const isSuperseded = (): boolean =>
            handoffSeq !== this.externalHandoffSeq ||
            !coordinator.IsHandoffGenerationCurrent(coordinatorGeneration);

        if (
            message.Type === 'MJ_EXT_START_SHARED_DAEMON' ||
            normalizedPayload.Topology === 'topology-a-shared-daemon'
        ) {
            await WebExtensionBrowserBridge.EnsureAudioDaemonHost();
            if (isSuperseded()) {
                return {
                    Accepted: false,
                    ActiveTopology: normalizedPayload.Topology,
                    ZeroBlipGuaranteed: false,
                    ExtensionVersion: this.version,
                    BrandSlug: this.brandSlug,
                    RunPrivacyMode: resolvedPrivacyMode,
                    ErrorMessage: 'Session handoff superseded by a newer request.',
                };
            }
            ExtensionOffscreenAudioDaemon.Instance.StartOrAttachSession({
                SessionID: normalizedPayload.SessionID,
                ConversationID: normalizedPayload.ConversationID,
                AgentID: normalizedPayload.AgentID,
            });
            coordinator.StartTopologyASharedDaemon(
                {
                    SessionID: normalizedPayload.SessionID,
                    ConversationID: normalizedPayload.ConversationID,
                    AgentID: normalizedPayload.AgentID,
                    HostOrigin: normalizedPayload.HostOrigin,
                    RunPrivacyMode: resolvedPrivacyMode,
                },
                { ExpectedGeneration: coordinatorGeneration }
            );
        }

        if (isSuperseded()) {
            return {
                Accepted: false,
                ActiveTopology: normalizedPayload.Topology,
                ZeroBlipGuaranteed: false,
                ExtensionVersion: this.version,
                BrandSlug: this.brandSlug,
                RunPrivacyMode: resolvedPrivacyMode,
                ErrorMessage: 'Session handoff superseded by a newer request.',
            };
        }

        return coordinator.HandleExternalHandoffRequest(normalizedPayload, {
            ExpectedGeneration: coordinatorGeneration,
        });
    }

    private configureSidePanelBehavior(): void {
        void WebExtensionBrowserBridge.ConfigureSidePanelBehavior('sidepanel.html');
    }

    private async openBrowserSidePanel(windowId?: number): Promise<boolean> {
        await WebExtensionBrowserBridge.OpenSidePanel({ WindowId: windowId, PanelPath: 'sidepanel.html' });
        return true;
    }
}
