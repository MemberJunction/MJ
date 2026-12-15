/**
 * @fileoverview Manifest V3 Content Script Runtime (`content-script.ts`) for the
 * MemberJunction Browser Extension.
 *
 * Bootstraps:
 * - {@link InPageContentScriptExecutor} (Mode 1 DOM grounding via `INTERACTIVITYPROBE`,
 *   element index/selector click/fill/scroll, and `ReresolveTarget` healing)
 * - {@link CoachMarkOverlayRenderer} (isolated Shadow-DOM Coach-Mark Spotlight ring)
 * - {@link SensitivePageGuard} (automatic password/CC/OTP masking and auth/MFA detection)
 * - SPA Navigation Watcher (`popstate` / `hashchange` / URL change notifications)
 */

import {
    BrowserClickRequest,
    BrowserCoachMarkRequest,
    BrowserFillInputRequest,
    BrowserOperationResult,
    BrowserPageStateSnapshot,
    BrowserScrollRequest,
    BrowserWaitForActionRequest,
    CoachMarkOverlayRenderer,
    InPageContentScriptExecutor,
    SensitivePageGuard,
} from '@memberjunction/browser-extension-core';

/**
 * Discriminated union message envelope sent from the Extension Service Worker or Side Panel
 * to the Content Script — strongly typed with zero `as unknown as` casts.
 */
export type ContentScriptCommandEnvelope =
    | { Type: 'MJ_CS_GET_PAGE_STATE'; Payload?: Record<string, never> }
    | { Type: 'MJ_CS_CLICK_ELEMENT'; Payload: BrowserClickRequest }
    | { Type: 'MJ_CS_FILL_INPUT'; Payload: BrowserFillInputRequest }
    | { Type: 'MJ_CS_SCROLL'; Payload: BrowserScrollRequest }
    | { Type: 'MJ_CS_HIGHLIGHT_ELEMENT'; Payload: BrowserCoachMarkRequest }
    | { Type: 'MJ_CS_CLEAR_HIGHLIGHTS'; Payload?: { HighlightId?: string } }
    | { Type: 'MJ_CS_WAIT_FOR_USER_ACTION'; Payload: BrowserWaitForActionRequest }
    | { Type: 'MJ_CS_EXTRACT_SECRET_VALUE'; Payload: { Selector: string } };

/**
 * Alias for {@link ContentScriptCommandEnvelope}.
 */
export type ContentScriptCommandMessage = ContentScriptCommandEnvelope;

/**
 * Active Content Script runtime bound to a browser tab's `Document` and `Window`.
 */
export class ExtensionContentScriptRuntime {
    public readonly Guard: SensitivePageGuard;
    public readonly CoachMarks: CoachMarkOverlayRenderer;
    public readonly Executor: InPageContentScriptExecutor;
    private readonly doc: Document;
    private readonly win: Window;
    private lastKnownUrl = '';

    public constructor(options?: {
        Document?: Document;
        Window?: Window;
        Guard?: SensitivePageGuard;
    }) {
        this.doc = options?.Document ?? document;
        this.win = options?.Window ?? window;
        this.Guard = options?.Guard ?? new SensitivePageGuard();
        this.CoachMarks = new CoachMarkOverlayRenderer({ Document: this.doc });
        this.Executor = new InPageContentScriptExecutor({
            Document: this.doc,
            Window: this.win,
            Guard: this.Guard,
            OverlayRenderer: this.CoachMarks,
        });
    }

    /**
     * Initialize the content script on the current page:
     * - Sets `data-mj-extension-content-script="ready"` on `document.documentElement`
     * - Registers Chrome runtime message listener (`chrome.runtime.onMessage`)
     * - Registers SPA URL change observers
     */
    public Initialize(): void {
        if (this.doc.documentElement) {
            this.doc.documentElement.setAttribute('data-mj-extension-content-script', 'ready');
        }
        this.lastKnownUrl = this.win.location?.href ?? '';

        this.registerChromeMessageListener();
        this.registerNavigationObservers();
    }

    /**
     * Dispatch a strongly-typed command envelope to the underlying `InPageContentScriptExecutor`.
     */
    public async HandleCommand(
        message: ContentScriptCommandEnvelope
    ): Promise<
        | BrowserPageStateSnapshot
        | BrowserOperationResult<Record<string, unknown>>
        | { SecretValue: string | null }
    > {
        const currentUrl = this.win.location?.href ?? '';
        const domainBlocked = Boolean(currentUrl && this.Guard.IsDomainBlocked(currentUrl));

        switch (message.Type) {
            case 'MJ_CS_GET_PAGE_STATE':
                return this.Executor.GetPageState();

            case 'MJ_CS_CLICK_ELEMENT':
                if (domainBlocked) {
                    return this.blockedDomainResult('ClickElement', currentUrl);
                }
                return this.Executor.ClickElement(message.Payload);

            case 'MJ_CS_FILL_INPUT':
                if (domainBlocked) {
                    return this.blockedDomainResult('FillInput', currentUrl);
                }
                return this.Executor.FillInput(message.Payload);

            case 'MJ_CS_SCROLL':
                if (domainBlocked) {
                    return this.blockedDomainResult('Scroll', currentUrl);
                }
                return this.Executor.Scroll(message.Payload);

            case 'MJ_CS_HIGHLIGHT_ELEMENT':
                if (domainBlocked) {
                    return this.blockedDomainResult('HighlightElement', currentUrl);
                }
                return this.Executor.HighlightElement(message.Payload);

            case 'MJ_CS_CLEAR_HIGHLIGHTS':
                return this.Executor.ClearHighlights(message.Payload?.HighlightId);

            case 'MJ_CS_WAIT_FOR_USER_ACTION':
                return this.Executor.WaitForUserAction(message.Payload);

            case 'MJ_CS_EXTRACT_SECRET_VALUE': {
                if (domainBlocked) {
                    return { SecretValue: null };
                }
                const secret = await this.Executor.ExtractSecretValue(message.Payload.Selector);
                return { SecretValue: secret };
            }
        }
    }

    private blockedDomainResult(
        operation: string,
        currentUrl: string
    ): BrowserOperationResult<Record<string, unknown>> {
        return {
            Success: false,
            BackendUsed: 'content-script',
            EscalatedToDebugger: false,
            ErrorCode: 'domain_blocked',
            ErrorMessage: `${operation} on "${currentUrl}" is blocked by SensitivePageGuard policy.`,
        };
    }

    private registerChromeMessageListener(): void {
        const globalObj = globalThis as Record<string, unknown>;
        const chromeObj = globalObj['chrome'] as
            | {
                  runtime?: {
                      id?: string;
                      onMessage?: {
                          addListener?: (
                              cb: (
                                  msg: ContentScriptCommandEnvelope,
                                  sender: { id?: string; tab?: unknown } | undefined,
                                  sendResponse: (res: unknown) => void
                              ) => boolean | void
                          ) => void;
                      };
                  };
              }
            | undefined;

        if (!chromeObj?.runtime?.onMessage?.addListener) {
            return;
        }

        const expectedRuntimeId = chromeObj.runtime.id;

        chromeObj.runtime.onMessage.addListener(
            (
                msg: ContentScriptCommandEnvelope,
                sender: { id?: string; tab?: unknown } | undefined,
                sendResponse: (res: unknown) => void
            ): boolean | void => {
                if (!msg || typeof msg.Type !== 'string' || !msg.Type.startsWith('MJ_CS_')) {
                    return undefined;
                }
                if (
                    expectedRuntimeId &&
                    (!sender || sender.id !== expectedRuntimeId || Boolean(sender.tab))
                ) {
                    sendResponse({ Success: false, Error: 'unauthorized_sender' });
                    return false;
                }
                this.HandleCommand(msg)
                    .then((res) => sendResponse(res))
                    .catch((err: unknown) =>
                        sendResponse({
                            Success: false,
                            ErrorMessage: err instanceof Error ? err.message : String(err),
                        })
                    );
                return true; // keep message channel open for async response
            }
        );
    }

    private registerNavigationObservers(): void {
        const checkUrlChange = (): void => {
            const currentUrl = this.win.location?.href ?? '';
            if (currentUrl && currentUrl !== this.lastKnownUrl) {
                this.lastKnownUrl = currentUrl;
                this.notifyUrlChanged(currentUrl);
            }
        };

        this.win.addEventListener('popstate', checkUrlChange);
        this.win.addEventListener('hashchange', checkUrlChange);
    }

    private notifyUrlChanged(newUrl: string): void {
        const globalObj = globalThis as Record<string, unknown>;
        const chromeObj = globalObj['chrome'] as
            | {
                  runtime?: {
                      sendMessage?: (msg: Record<string, unknown>) => void;
                  };
              }
            | undefined;

        try {
            chromeObj?.runtime?.sendMessage?.({
                Type: 'MJ_EXT_TAB_URL_CHANGED',
                Url: newUrl,
                Title: this.doc.title,
            });
        } catch {
            // Ignore when extension context is invalidated or running outside Chrome runtime
        }
    }
}

/**
 * Bootstrap the Content Script runtime in the current window if running inside a browser document.
 */
export function BootstrapContentScript(): ExtensionContentScriptRuntime | null {
    if (typeof document === 'undefined' || typeof window === 'undefined') {
        return null;
    }
    const runtime = new ExtensionContentScriptRuntime();
    runtime.Initialize();
    const winRecord = window as unknown as Record<string, unknown>;
    winRecord['__MJ_EXTENSION_CONTENT_RUNTIME__'] = runtime;
    return runtime;
}
