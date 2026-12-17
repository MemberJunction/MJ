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
    MatchesExternallyConnectable,
} from '@memberjunction/browser-extension-core';
import { ExtensionOffscreenAudioDaemon } from './offscreen-audio.js';
import { WebExtensionBrowserBridge } from './web-extension-bridge.js';

/**
 * Strongly-typed Chrome/WebExtension `runtime.MessageSender` subset used for sender verification.
 */
// case-violation-ok-legacy-back-compat: Published exported type contract — renaming breaks external consumers
export interface ServiceWorkerMessageSender {
    id?: string;
    url?: string;
    origin?: string;
    tab?: {
        id?: number;
        url?: string;
        windowId?: number;
    };
}

/**
 * Privileged extension-internal runtime message envelope accepted ONLY from non-tab extension contexts
 * (`sender.id === chrome.runtime.id && !sender.tab && (!sender.url || sender.url.startsWith(chrome.runtime.getURL('')))`).
 */
export interface ServiceWorkerInternalMessage {
    Type: string;
    Payload?: Record<string, unknown>;
}

const PORTAL_HANDOFF_MESSAGE_TYPES: ReadonlySet<string> = new Set([
    'MJ_EXT_PING',
    'MJ_EXT_SESSION_HANDOFF',
    'MJ_EXT_START_SHARED_DAEMON',
    'MJ_EXT_LAUNCH_PLAYBOOK',
]);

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
    private readonly pendingAttach = new Map<number, Promise<void>>();
    private readonly tabLifecycleChain = new Map<number, Promise<void>>();

    /**
     * Request optional `"debugger"` permission if not already granted and attach CDP 1.3 to `tabId`.
     * Serializes concurrent attach/detach transitions per tab and coalesces overlapping attaches.
     */
    public async Attach(tabId: number): Promise<void> {
        if (this.attachedTabs.has(tabId)) {
            return;
        }
        const existingAttach = this.pendingAttach.get(tabId);
        if (existingAttach) {
            return existingAttach;
        }
        const attachPromise = this.enqueueTabTransition(tabId, async () => {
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
        }).finally(() => {
            if (this.pendingAttach.get(tabId) === attachPromise) {
                this.pendingAttach.delete(tabId);
            }
        });
        this.pendingAttach.set(tabId, attachPromise);
        return attachPromise;
    }

    /**
     * Detach CDP 1.3 from `tabId`, serialized after any in-flight attach on the same tab.
     */
    public async Detach(tabId: number): Promise<void> {
        return this.enqueueTabTransition(tabId, async () => {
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
        });
    }

    private enqueueTabTransition(tabId: number, work: () => Promise<void>): Promise<void> {
        const previous = this.tabLifecycleChain.get(tabId) ?? Promise.resolve();
        const next = previous.catch(() => undefined).then(work);
        const settled = next.finally(() => {
            if (this.tabLifecycleChain.get(tabId) === settled) {
                this.tabLifecycleChain.delete(tabId);
            }
        });
        this.tabLifecycleChain.set(tabId, settled);
        return next;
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
    private externallyConnectableMatches: string[] = [];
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
        if (Array.isArray(source?.ExternallyConnectableMatches)) {
            this.externallyConnectableMatches = [...source.ExternallyConnectableMatches];
        }

        const chromeObj = globalObj['chrome'] as
            | {
                  runtime?: {
                      getManifest?: () => {
                          version?: string;
                          short_name?: string;
                          externally_connectable?: { matches?: string[] };
                      };
                  };
              }
            | undefined;
        const manifest = chromeObj?.runtime?.getManifest?.();
        if (!this.version && manifest?.version) {
            this.version = manifest.version;
        }
        if (!this.brandSlug && manifest?.short_name) {
            this.brandSlug = manifest.short_name.toLowerCase().replace(/[^a-z0-9-]+/g, '-');
        }
        if (
            this.externallyConnectableMatches.length === 0 &&
            Array.isArray(manifest?.externally_connectable?.matches)
        ) {
            this.externallyConnectableMatches = [...manifest.externally_connectable.matches];
        }
    }

    /**
     * Configure brand metadata (hydrating from `brand-config.js` when omitted) and register Chrome Service Worker listeners.
     */
    public Initialize(config?: {
        BrandSlug?: string;
        Version?: string;
        RunPrivacyMode?: ExtensionRunPrivacyMode;
        ExternallyConnectableMatches?: string[];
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
        if (Array.isArray(config?.ExternallyConnectableMatches)) {
            this.externallyConnectableMatches = [...config.ExternallyConnectableMatches];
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
     * Verifies whether `sender` is a privileged extension-internal context (e.g. `sidepanel.html` or
     * offscreen document) — never a web tab (`!sender.tab`).
     */
    public IsAuthorizedInternalSender(sender?: ServiceWorkerMessageSender | null): boolean {
        const runtimeInfo = this.getRuntimeIdentity();
        if (!sender || !runtimeInfo.RuntimeId || sender.id !== runtimeInfo.RuntimeId) {
            return false;
        }
        if (sender.tab) {
            return false;
        }
        if (sender.url && runtimeInfo.ExtensionBaseUrl && !sender.url.startsWith(runtimeInfo.ExtensionBaseUrl)) {
            return false;
        }
        return true;
    }

    /**
     * Verifies whether `sender` is allowed to deliver portal handoff commands (`MJ_EXT_PING`,
     * `MJ_EXT_SESSION_HANDOFF`, `MJ_EXT_START_SHARED_DAEMON`, `MJ_EXT_LAUNCH_PLAYBOOK`) over
     * `runtime.onMessage`: requires matching `sender.id === chrome.runtime.id` AND either a
     * non-tab extension context or a URL matching `ExternallyConnectableMatches`.
     */
    public IsAuthorizedPortalRuntimeSender(sender?: ServiceWorkerMessageSender | null): boolean {
        if (this.IsAuthorizedInternalSender(sender)) {
            return true;
        }
        const runtimeInfo = this.getRuntimeIdentity();
        if (!sender || !runtimeInfo.RuntimeId || sender.id !== runtimeInfo.RuntimeId) {
            return false;
        }
        const senderUrl = sender.url || sender.tab?.url || '';
        return MatchesExternallyConnectable(senderUrl, this.externallyConnectableMatches);
    }

    /**
     * Verifies whether an external `onMessageExternal` sender URL matches `ExternallyConnectableMatches`.
     */
    public IsAuthorizedExternalSender(sender?: ServiceWorkerMessageSender | null): boolean {
        const senderUrl = sender?.url || sender?.tab?.url || '';
        return MatchesExternallyConnectable(senderUrl, this.externallyConnectableMatches);
    }

    /**
     * Authorizes and routes an incoming `chrome.runtime.onMessage` message, enforcing strict
     * sender checks for privileged internal commands vs portal handoff commands.
     */
    public async HandleRuntimeMessage(
        message: ServiceWorkerInternalMessage,
        sender?: ServiceWorkerMessageSender | null
    ): Promise<Record<string, unknown> | ExtensionSessionHandoffAck> {
        const msgType = message?.Type;
        if (typeof msgType !== 'string' || !msgType) {
            return { Success: false, Error: 'invalid_message' };
        }
        if (PORTAL_HANDOFF_MESSAGE_TYPES.has(msgType)) {
            if (!this.IsAuthorizedPortalRuntimeSender(sender)) {
                return { Success: false, Accepted: false, Error: 'unauthorized_sender' };
            }
            const verifiedOrigin = this.extractVerifiedSenderOrigin(sender);
            const incomingPayload = message.Payload as unknown as
                | (ExtensionSessionHandoffPayload & { Origin?: string })
                | undefined;
            const stampedPayload =
                incomingPayload && verifiedOrigin
                    ? {
                          ...incomingPayload,
                          HostOrigin: verifiedOrigin,
                          Origin: verifiedOrigin,
                      }
                    : incomingPayload;
            return this.HandleExternalMessage({
                Type: msgType as ServiceWorkerExternalMessage['Type'],
                Payload: stampedPayload,
            });
        }
        if (!this.IsAuthorizedInternalSender(sender)) {
            return { Success: false, Error: 'unauthorized_sender' };
        }
        if (msgType === 'MJ_EXT_SIGN_OUT') {
            this.externalHandoffSeq += 1;
            ExtensionOffscreenAudioDaemon.Instance.StopSession();
            ExtensionSessionHandoffCoordinator.Instance.Reset();
            return { Success: true, SignedOut: true };
        }
        return { Success: false, Error: `unsupported_message:${msgType}` };
    }

    /**
     * Handle an incoming `externally_connectable` message from an allowed host portal.
     * When `sender` is provided, verifies `sender.url` against `ExternallyConnectableMatches`.
     */
    public async HandleExternalMessage(
        message: ServiceWorkerExternalMessage,
        sender?: ServiceWorkerMessageSender
    ): Promise<
        | {
              Installed: true;
              Version: string;
              BrandSlug: string;
              ActiveTopology: string;
          }
        | {
              Success: false;
              Accepted?: false;
              Error: 'unauthorized_sender';
          }
        | ExtensionSessionHandoffAck
    > {
        if (sender !== undefined && !this.IsAuthorizedExternalSender(sender)) {
            return {
                Success: false,
                Accepted: false,
                Error: 'unauthorized_sender',
            };
        }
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

        const verifiedSenderOrigin = this.extractVerifiedSenderOrigin(sender);
        const resolvedPrivacyMode = payload.RunPrivacyMode ?? this.runPrivacyMode;
        const normalizedPayload: ExtensionSessionHandoffPayload & { Origin?: string } = {
            ...payload,
            ...(verifiedSenderOrigin
                ? { HostOrigin: verifiedSenderOrigin, Origin: verifiedSenderOrigin }
                : {}),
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

    private extractVerifiedSenderOrigin(sender?: ServiceWorkerMessageSender | null): string | null {
        const rawUrl = sender?.url || sender?.tab?.url || '';
        if (!rawUrl.trim()) {
            return null;
        }
        try {
            const parsed = new URL(rawUrl.trim());
            if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
                return parsed.origin;
            }
        } catch {
            return null;
        }
        return null;
    }

    private getRuntimeIdentity(): { RuntimeId: string | null; ExtensionBaseUrl: string } {
        const globalObj = globalThis as Record<string, unknown>;
        const extObj = (globalObj['browser'] ?? globalObj['chrome']) as
            | {
                  runtime?: {
                      id?: string;
                      getURL?: (path: string) => string;
                  };
              }
            | undefined;
        const runtimeId =
            typeof extObj?.runtime?.id === 'string' && extObj.runtime.id.length > 0
                ? extObj.runtime.id
                : null;
        const extensionBaseUrl =
            typeof extObj?.runtime?.getURL === 'function'
                ? extObj.runtime.getURL('')
                : runtimeId
                  ? `chrome-extension://${runtimeId}/`
                  : '';
        return { RuntimeId: runtimeId, ExtensionBaseUrl: extensionBaseUrl };
    }

    private configureSidePanelBehavior(): void {
        void WebExtensionBrowserBridge.ConfigureSidePanelBehavior('sidepanel.html');
    }

    private async openBrowserSidePanel(windowId?: number): Promise<boolean> {
        await WebExtensionBrowserBridge.OpenSidePanel({ WindowId: windowId, PanelPath: 'sidepanel.html' });
        return true;
    }
}
