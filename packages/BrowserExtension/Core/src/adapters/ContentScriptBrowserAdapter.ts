/**
 * @fileoverview Mode 1 (`'content-script'` — Recommended Default) Browser Adapter
 * for the MemberJunction Browser Extension.
 *
 * Implements {@link IBrowserControlAdapter} using:
 * - Manifest V3 Content Scripts (`IContentScriptDomBridge` / `InPageContentScriptExecutor`)
 * - Shared `@memberjunction/computer-use/browser-probe` DOM grounding (`INTERACTIVITYPROBE`)
 * - `chrome.tabs.captureVisibleTab` for viewport screenshot capture
 * - Shadow-DOM Coach-Mark Spotlight overlays (`HighlightElement`, `ClearHighlights`)
 * - Zero Chrome `"<BrandName> is debugging this browser"` banner!
 *
 * @module @memberjunction/browser-extension-core
 */

import type {
    BrowserClickRequest,
    BrowserCoachMarkRequest,
    BrowserExecutionGuard,
    BrowserFillInputRequest,
    BrowserOperationResult,
    BrowserPageStateSnapshot,
    BrowserScrollRequest,
    BrowserWaitForActionRequest,
    IBrowserControlAdapter,
    IContentScriptDomBridge,
} from '../types/extension-types.js';
import { IsAllowedNavigationUrlScheme, SensitivePageGuard } from '../security/SensitivePageGuard.js';
import { IsExecutionIdentityBlocked } from './ExecutionGuardHelper.js';

/**
 * Options for constructing {@link ContentScriptBrowserAdapter}.
 */
export interface ContentScriptBrowserAdapterOptions {
    /** Content Script DOM execution bridge (`InPageContentScriptExecutor` or MV3 message port). */
    DomBridge: IContentScriptDomBridge;
    /** Sensitive page & field guard. */
    Guard?: SensitivePageGuard;
    /** Optional tab navigation handler (`chrome.tabs.update`). */
    NavigateTab?: (url: string) => Promise<void>;
    /** Optional visible tab screenshot capture (`chrome.tabs.captureVisibleTab`). */
    CaptureVisibleTab?: () => Promise<string>;
    /** Optional active tab ID provider used to enforce `ExecutionGuard.ExpectedTabId`. */
    GetActiveTabId?: () => Promise<number>;
    /** Optional active tab metadata provider used to enforce `ExecutionGuard.ExpectedUrl`. */
    GetActiveTabMetadata?: (tabId: number) => Promise<{ Url: string; Title: string }>;
}

/**
 * Mode 1 (`'content-script'`, Recommended Default) Browser Adapter.
 */
export class ContentScriptBrowserAdapter implements IBrowserControlAdapter {
    public readonly BackendMode = 'content-script' as const;

    private readonly domBridge: IContentScriptDomBridge;
    private readonly guard: SensitivePageGuard;
    private readonly navigateTab?: (url: string) => Promise<void>;
    private readonly captureVisibleTab?: () => Promise<string>;
    private readonly getActiveTabId?: () => Promise<number>;
    private readonly getActiveTabMetadata?: (tabId: number) => Promise<{ Url: string; Title: string }>;

    public constructor(options: ContentScriptBrowserAdapterOptions) {
        this.domBridge = options.DomBridge;
        this.guard = options.Guard ?? new SensitivePageGuard();
        this.navigateTab = options.NavigateTab;
        this.captureVisibleTab = options.CaptureVisibleTab;
        this.getActiveTabId = options.GetActiveTabId;
        this.getActiveTabMetadata = options.GetActiveTabMetadata;
    }

    /**
     * Navigates the active tab after checking {@link SensitivePageGuard} and any {@link BrowserExecutionGuard}.
     */
    public async Navigate(
        url: string,
        executionGuard?: BrowserExecutionGuard
    ): Promise<BrowserOperationResult<{ Url: string }>> {
        if (await this.isIdentityBlocked(executionGuard)) {
            return this.cancelledResult('Navigate');
        }
        if (!IsAllowedNavigationUrlScheme(url)) {
            return {
                Success: false,
                BackendUsed: 'content-script',
                EscalatedToDebugger: false,
                ErrorCode: 'unsafe_url_scheme',
                ErrorMessage: `Navigation to "${url}" is rejected: only http:// and https:// URLs are permitted.`,
            };
        }
        if (this.guard.IsDomainBlocked(url)) {
            return {
                Success: false,
                BackendUsed: 'content-script',
                EscalatedToDebugger: false,
                ErrorCode: 'domain_blocked',
                ErrorMessage: `Navigation to "${url}" is blocked by SensitivePageGuard policy.`,
            };
        }

        if (this.navigateTab) {
            if (await this.isIdentityBlocked(executionGuard)) {
                return this.cancelledResult('Navigate');
            }
            await this.navigateTab(url);
        }

        return {
            Success: true,
            BackendUsed: 'content-script',
            EscalatedToDebugger: false,
            Data: { Url: url },
        };
    }

    /**
     * Captures the active tab's DOM state, interactive elements, and metadata signals.
     */
    public async GetPageState(): Promise<BrowserOperationResult<BrowserPageStateSnapshot>> {
        const snapshot = await this.domBridge.GetPageState();
        if (this.guard.IsDomainBlocked(snapshot.Url)) {
            return {
                Success: false,
                BackendUsed: 'content-script',
                EscalatedToDebugger: false,
                ErrorCode: 'domain_blocked',
                ErrorMessage: `Page inspection on "${snapshot.Url}" is blocked by SensitivePageGuard policy.`,
            };
        }

        return {
            Success: true,
            BackendUsed: 'content-script',
            EscalatedToDebugger: false,
            Data: this.guard.SanitizePageSnapshot(snapshot),
        };
    }

    /**
     * Clicks an interactive element in Mode 1 (`'content-script'`).
     */
    public async ClickElement(request: BrowserClickRequest): Promise<BrowserOperationResult<{
        ClickedIndex?: number;
        Selector?: string;
        Healed: boolean;
    }>> {
        if (await this.isIdentityBlocked(request.ExecutionGuard)) {
            return this.cancelledResult('ClickElement');
        }
        const safetyDenial = await this.checkActivePageSafety<{
            ClickedIndex?: number;
            Selector?: string;
            Healed: boolean;
        }>('ClickElement', { checkAuthOrMfa: true });
        if (safetyDenial) {
            return safetyDenial;
        }
        return this.domBridge.ClickElement(request);
    }

    /**
     * Fills an input element in Mode 1 (`'content-script'`).
     */
    public async FillInput(request: BrowserFillInputRequest): Promise<BrowserOperationResult<{
        FilledIndex?: number;
        Selector?: string;
        Healed: boolean;
    }>> {
        if (await this.isIdentityBlocked(request.ExecutionGuard)) {
            return this.cancelledResult('FillInput');
        }
        const safetyDenial = await this.checkActivePageSafety<{
            FilledIndex?: number;
            Selector?: string;
            Healed: boolean;
        }>('FillInput', { checkAuthOrMfa: true });
        if (safetyDenial) {
            return safetyDenial;
        }
        return this.domBridge.FillInput(request);
    }

    /**
     * Scrolls the page in Mode 1 (`'content-script'`).
     */
    public async Scroll(request: BrowserScrollRequest): Promise<BrowserOperationResult<{
        ScrollX: number;
        ScrollY: number;
    }>> {
        if (await this.isIdentityBlocked(request.ExecutionGuard)) {
            return this.cancelledResult('Scroll');
        }
        const safetyDenial = await this.checkActivePageSafety<{
            ScrollX: number;
            ScrollY: number;
        }>('Scroll', { checkAuthOrMfa: true });
        if (safetyDenial) {
            return safetyDenial;
        }
        return this.domBridge.Scroll(request);
    }

    /**
     * Renders a Shadow-DOM Coach-Mark Spotlight ring on the page.
     */
    public async HighlightElement(request: BrowserCoachMarkRequest): Promise<BrowserOperationResult<{
        HighlightId: string;
    }>> {
        if (await this.isIdentityBlocked(request.ExecutionGuard)) {
            return this.cancelledResult('HighlightElement');
        }
        const safetyDenial = await this.checkActivePageSafety<{
            HighlightId: string;
        }>('HighlightElement', { checkAuthOrMfa: false });
        if (safetyDenial) {
            return safetyDenial;
        }
        return this.domBridge.HighlightElement(request);
    }

    /**
     * Clears active Coach-Mark Spotlight overlays.
     */
    public async ClearHighlights(
        highlightId?: string,
        executionGuard?: BrowserExecutionGuard
    ): Promise<BrowserOperationResult<{
        ClearedCount: number;
    }>> {
        if (await this.isIdentityBlocked(executionGuard)) {
            return this.cancelledResult('ClearHighlights');
        }
        return this.domBridge.ClearHighlights(highlightId);
    }

    /**
     * Waits for a user action on the page.
     */
    public async WaitForUserAction(request: BrowserWaitForActionRequest): Promise<BrowserOperationResult<{
        Completed: boolean;
        TriggeredBy: string;
    }>> {
        if (await this.isIdentityBlocked(request.ExecutionGuard)) {
            return this.cancelledResult('WaitForUserAction');
        }
        return this.domBridge.WaitForUserAction(request);
    }

    /**
     * Captures a viewport screenshot via `chrome.tabs.captureVisibleTab` after enforcing
     * {@link SensitivePageGuard} blocked-domain and Auth/MFA screen suppression checks.
     */
    public async CaptureScreenshot(): Promise<BrowserOperationResult<{ Base64Jpeg: string }>> {
        if (!this.captureVisibleTab) {
            return {
                Success: false,
                BackendUsed: 'content-script',
                EscalatedToDebugger: false,
                ErrorCode: 'screenshot_unavailable',
                ErrorMessage: 'CaptureVisibleTab callback is not configured.',
            };
        }

        if (this.getActiveTabId && this.getActiveTabMetadata) {
            try {
                const tabId = await this.getActiveTabId();
                const meta = await this.getActiveTabMetadata(tabId);
                if (this.guard.IsDomainBlocked(meta.Url)) {
                    return {
                        Success: false,
                        BackendUsed: 'content-script',
                        EscalatedToDebugger: false,
                        ErrorCode: 'domain_blocked',
                        ErrorMessage: `Screenshot capture on "${meta.Url}" is blocked by SensitivePageGuard policy.`,
                    };
                }
                if (
                    this.guard.DetectAuthOrMfaScreen({
                        Url: meta.Url,
                        Title: meta.Title,
                        VisibleText: '',
                        HasPasswordInput: false,
                        HasOtpInput: false,
                    })
                ) {
                    return {
                        Success: false,
                        BackendUsed: 'content-script',
                        EscalatedToDebugger: false,
                        ErrorCode: 'auth_screen_paused',
                        ErrorMessage: 'Screenshot capture is paused on login/MFA screens.',
                    };
                }
            } catch {
                return {
                    Success: false,
                    BackendUsed: 'content-script',
                    EscalatedToDebugger: false,
                    ErrorCode: 'domain_blocked',
                    ErrorMessage: 'Screenshot capture blocked: unable to verify active tab safety.',
                };
            }
        }

        try {
            const snapshot = await this.domBridge.GetPageState();
            if (this.guard.IsDomainBlocked(snapshot.Url)) {
                return {
                    Success: false,
                    BackendUsed: 'content-script',
                    EscalatedToDebugger: false,
                    ErrorCode: 'domain_blocked',
                    ErrorMessage: `Screenshot capture on "${snapshot.Url}" is blocked by SensitivePageGuard policy.`,
                };
            }
            if (
                snapshot.IsAuthOrMfaScreen ||
                this.guard.DetectAuthOrMfaScreen({
                    Url: snapshot.Url,
                    Title: snapshot.Title,
                    VisibleText: snapshot.VisibleTextExcerpt,
                    HasPasswordInput: false,
                    HasOtpInput: false,
                })
            ) {
                return {
                    Success: false,
                    BackendUsed: 'content-script',
                    EscalatedToDebugger: false,
                    ErrorCode: 'auth_screen_paused',
                    ErrorMessage: 'Screenshot capture is paused on login/MFA screens.',
                };
            }
        } catch {
            return {
                Success: false,
                BackendUsed: 'content-script',
                EscalatedToDebugger: false,
                ErrorCode: 'domain_blocked',
                ErrorMessage: 'Screenshot capture blocked: unable to inspect active page safety.',
            };
        }

        const raw = await this.captureVisibleTab();
        const cleaned = raw.startsWith('data:') && raw.includes(',')
            ? raw.slice(raw.indexOf(',') + 1)
            : raw;

        return {
            Success: true,
            BackendUsed: 'content-script',
            EscalatedToDebugger: false,
            Data: { Base64Jpeg: cleaned },
        };
    }

    /**
     * No-op in Mode 1 (`'content-script'` never attaches `chrome.debugger`).
     */
    public async DetachDebugger(): Promise<void> {
        // Mode 1 never attaches chrome.debugger
    }

    private async checkActivePageSafety<TData>(
        operation: string,
        options: { checkAuthOrMfa: boolean }
    ): Promise<BrowserOperationResult<TData> | null> {
        if (this.getActiveTabId && this.getActiveTabMetadata) {
            try {
                const tabId = await this.getActiveTabId();
                const meta = await this.getActiveTabMetadata(tabId);
                if (this.guard.IsDomainBlocked(meta.Url)) {
                    return {
                        Success: false,
                        BackendUsed: 'content-script',
                        EscalatedToDebugger: false,
                        ErrorCode: 'domain_blocked',
                        ErrorMessage: `${operation} on "${meta.Url}" is blocked by SensitivePageGuard policy.`,
                    };
                }
                if (
                    options.checkAuthOrMfa &&
                    this.guard.DetectAuthOrMfaScreen({
                        Url: meta.Url,
                        Title: meta.Title,
                        VisibleText: '',
                        HasPasswordInput: false,
                        HasOtpInput: false,
                    })
                ) {
                    return {
                        Success: false,
                        BackendUsed: 'content-script',
                        EscalatedToDebugger: false,
                        ErrorCode: 'auth_screen_paused',
                        ErrorMessage: `${operation} is paused on login/MFA screens by SensitivePageGuard policy.`,
                    };
                }
            } catch {
                return {
                    Success: false,
                    BackendUsed: 'content-script',
                    EscalatedToDebugger: false,
                    ErrorCode: 'domain_blocked',
                    ErrorMessage: `${operation} blocked: unable to verify active tab safety.`,
                };
            }
            return null;
        }

        if (typeof this.domBridge.GetPageState === 'function') {
            try {
                const snapshot = await this.domBridge.GetPageState();
                if (snapshot?.Url) {
                    if (this.guard.IsDomainBlocked(snapshot.Url)) {
                        return {
                            Success: false,
                            BackendUsed: 'content-script',
                            EscalatedToDebugger: false,
                            ErrorCode: 'domain_blocked',
                            ErrorMessage: `${operation} on "${snapshot.Url}" is blocked by SensitivePageGuard policy.`,
                        };
                    }
                    if (
                        options.checkAuthOrMfa &&
                        (snapshot.IsAuthOrMfaScreen ||
                            this.guard.DetectAuthOrMfaScreen({
                                Url: snapshot.Url,
                                Title: snapshot.Title,
                                VisibleText: '',
                                HasPasswordInput: false,
                                HasOtpInput: false,
                            }))
                    ) {
                        return {
                            Success: false,
                            BackendUsed: 'content-script',
                            EscalatedToDebugger: false,
                            ErrorCode: 'auth_screen_paused',
                            ErrorMessage: `${operation} is paused on login/MFA screens by SensitivePageGuard policy.`,
                        };
                    }
                }
            } catch {
                // Fall through to domBridge which enforces its own domain/auth checks
            }
        }
        return null;
    }

    private async isIdentityBlocked(guard?: BrowserExecutionGuard): Promise<boolean> {
        return IsExecutionIdentityBlocked({
            TabId: null,
            Guard: guard,
            GetActiveTabId: this.getActiveTabId,
            GetActiveTabMetadata: this.getActiveTabMetadata,
        });
    }

    private cancelledResult<TData>(operation: string): BrowserOperationResult<TData> {
        return {
            Success: false,
            BackendUsed: 'content-script',
            EscalatedToDebugger: false,
            ErrorCode: 'operation_superseded',
            ErrorMessage: `${operation} was superseded or cancelled before dispatch.`,
        };
    }
}
