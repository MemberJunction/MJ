/**
 * @fileoverview Mode 2 (`'debugger-cdp'` — Power Mode) Browser Adapter for the MemberJunction
 * Browser Extension.
 *
 * Attaches `chrome.debugger` (Chrome DevTools Protocol v1.3) on demand to provide:
 * - Hardware-trusted mouse & keyboard dispatch (`Input.dispatchMouseEvent`, `Input.dispatchKeyEvent`,
 *   `Input.insertText`) where browser events carry `event.isTrusted === true`.
 * - Full DOM inspection piercing closed Shadow DOM roots and cross-origin `<iframe>` trees via
 *   `DOM.getDocument({ depth: -1, pierce: true })` and `Runtime.evaluate`.
 * - High-fidelity screenshot capture via `Page.captureScreenshot({ format: 'jpeg', quality: 80 })`.
 * - Automatic idle detachment (`DebuggerIdleDetachMs`, default `15_000` ms) so Chrome's
 *   `"<BrandName> is debugging this browser"` banner is only visible during active execution.
 *
 * @module @memberjunction/browser-extension-core
 */

import {
    BoundingBox,
    InteractiveElement,
    INTERACTIVITYPROBE,
    MapRawToInteractiveElement,
    type RawInteractiveElement,
} from '@memberjunction/computer-use/browser-probe';
import type {
    BrowserClickRequest,
    BrowserCoachMarkRequest,
    BrowserExecutionGuard,
    BrowserFillInputRequest,
    BrowserInteractiveElement,
    BrowserOperationResult,
    BrowserPageStateSnapshot,
    BrowserScrollRequest,
    BrowserWaitForActionRequest,
    IBrowserControlAdapter,
    IChromeDebuggerTransport,
    IContentScriptDomBridge,
} from '../types/extension-types.js';
import { IsAllowedNavigationUrlScheme, REDACTED_SENTINEL, SensitivePageGuard } from '../security/SensitivePageGuard.js';
import { IsExecutionIdentityBlocked, NormalizeExecutionIdentityUrl } from './ExecutionGuardHelper.js';

/** Default idle timeout (ms) before automatically detaching `chrome.debugger`. */
export const DEFAULT_DEBUGGER_IDLE_DETACH_MS = 15_000;

/**
 * Shape returned by `Runtime.evaluate` over CDP.
 */
interface CdpEvaluateResult<TValue> {
    result?: {
        type?: string;
        value?: TValue;
        description?: string;
    };
    exceptionDetails?: {
        text?: string;
        exception?: { description?: string };
    };
}

/**
 * Shape returned by `Page.captureScreenshot` over CDP.
 */
interface CdpScreenshotResult {
    data?: string;
}

/**
 * Shape returned by `DOM.getDocument` over CDP.
 */
interface CdpDomNode {
    nodeId: number;
    backendNodeId: number;
    nodeType: number;
    nodeName: string;
    localName?: string;
    nodeValue?: string;
    attributes?: string[];
    children?: CdpDomNode[];
    shadowRoots?: CdpDomNode[];
    contentDocument?: CdpDomNode;
}

interface CdpGetDocumentResult {
    root?: CdpDomNode;
}

interface CdpBoxModelResult {
    model?: {
        border?: number[];
        content?: number[];
        width?: number;
        height?: number;
    };
}

interface CdpTabSessionState {
    ActiveCalls: number;
    IdleTimer: ReturnType<typeof setTimeout> | null;
    AttachPromise: Promise<void> | null;
    PendingDetach: boolean;
}

interface RawInteractiveElementWithFormMeta extends RawInteractiveElement {
    tagName?: string;
    inputType?: string;
    autocomplete?: string;
    elementId?: string;
    elementName?: string;
}

/**
 * Options for constructing {@link ChromeDebuggerBrowserAdapter}.
 */
export interface ChromeDebuggerBrowserAdapterOptions {
    /** CDP transport bridging `chrome.debugger.attach` / `detach` / `sendCommand`. */
    DebuggerTransport: IChromeDebuggerTransport;
    /** Active tab ID provider. */
    GetActiveTabId: () => Promise<number>;
    /** Active tab URL/title provider. */
    GetActiveTabMetadata?: (tabId: number) => Promise<{ Url: string; Title: string }>;
    /**
     * Optional Content Script DOM bridge used for rendering Coach-Mark overlays
     * and waiting for user actions without holding CDP open unnecessarily.
     */
    DomBridge?: IContentScriptDomBridge;
    /** Sensitive page & field guard. */
    Guard?: SensitivePageGuard;
    /**
     * Idle timeout in milliseconds before auto-detaching `chrome.debugger` after a command completes.
     * Defaults to `15_000` ms. Pass `0` to detach immediately after every command.
     */
    DebuggerIdleDetachMs?: number;
}

/**
 * Mode 2 (`'debugger-cdp'`) Browser Adapter using Chrome DevTools Protocol v1.3.
 */
export class ChromeDebuggerBrowserAdapter implements IBrowserControlAdapter {
    public readonly BackendMode = 'debugger-cdp' as const;
    public readonly EnforcesLivePageSafetyOnDispatch = true;

    private readonly debuggerTransport: IChromeDebuggerTransport;
    private readonly getActiveTabId: () => Promise<number>;
    private readonly getActiveTabMetadata?: (tabId: number) => Promise<{ Url: string; Title: string }>;
    private readonly domBridge?: IContentScriptDomBridge;
    private readonly guard: SensitivePageGuard;
    private readonly idleDetachMs: number;

    private readonly tabSessions = new Map<number, CdpTabSessionState>();
    private readonly lastElementsByTab = new Map<
        number,
        { NormalizedUrl: string; Elements: BrowserInteractiveElement[]; IsAuthOrMfa: boolean }
    >();

    public constructor(options: ChromeDebuggerBrowserAdapterOptions) {
        this.debuggerTransport = options.DebuggerTransport;
        this.getActiveTabId = options.GetActiveTabId;
        this.getActiveTabMetadata = options.GetActiveTabMetadata;
        this.domBridge = options.DomBridge;
        this.guard = options.Guard ?? new SensitivePageGuard();
        this.idleDetachMs = options.DebuggerIdleDetachMs ?? DEFAULT_DEBUGGER_IDLE_DETACH_MS;
    }

    /**
     * Whether `chrome.debugger` is currently attached to any tracked tab.
     */
    public get IsAttached(): boolean {
        for (const tabId of this.tabSessions.keys()) {
            if (this.debuggerTransport.IsAttached(tabId)) {
                return true;
            }
        }
        return false;
    }

    /**
     * Navigates the active tab via CDP `Page.navigate`.
     */
    public async Navigate(
        url: string,
        executionGuard?: BrowserExecutionGuard
    ): Promise<BrowserOperationResult<{ Url: string }>> {
        if (this.isGuardBlocked(null, executionGuard)) {
            return this.cancelledResult('Navigate');
        }
        if (!IsAllowedNavigationUrlScheme(url)) {
            return {
                Success: false,
                BackendUsed: 'debugger-cdp',
                EscalatedToDebugger: false,
                ErrorCode: 'unsafe_url_scheme',
                ErrorMessage: `Navigation to "${url}" is rejected: only http:// and https:// URLs are permitted.`,
            };
        }
        if (this.guard.IsDomainBlocked(url)) {
            return {
                Success: false,
                BackendUsed: 'debugger-cdp',
                EscalatedToDebugger: false,
                ErrorCode: 'domain_blocked',
                ErrorMessage: `Navigation to "${url}" is blocked by SensitivePageGuard policy.`,
            };
        }

        const tabId = await this.resolveActiveTabIdOrNull();
        if (await this.isIdentityBlocked(tabId, executionGuard)) {
            return this.cancelledResult('Navigate');
        }
        return this.withDebuggerSession(tabId!, async () => {
            if (await this.isIdentityBlocked(tabId, executionGuard)) {
                return this.cancelledResult('Navigate');
            }
            await this.debuggerTransport.SendCommand(tabId!, 'Page.enable');
            if (await this.isIdentityBlocked(tabId, executionGuard)) {
                return this.cancelledResult('Navigate');
            }
            await this.debuggerTransport.SendCommand(tabId!, 'Page.navigate', { url });
            return {
                Success: true,
                BackendUsed: 'debugger-cdp',
                EscalatedToDebugger: false,
                Data: { Url: url },
            };
        });
    }

    /**
     * Captures the page state via CDP (`Runtime.evaluate` with `INTERACTIVITYPROBE` +
     * `DOM.getDocument({ depth: -1, pierce: true })` to pierce closed Shadow DOM and iframes),
     * sanitized through {@link SensitivePageGuard}.
     */
    public async GetPageState(): Promise<BrowserOperationResult<BrowserPageStateSnapshot>> {
        const tabId = await this.getActiveTabId();
        if (this.getActiveTabMetadata) {
            const meta = await this.getActiveTabMetadata(tabId);
            if (this.guard.IsDomainBlocked(meta.Url)) {
                return {
                    Success: false,
                    BackendUsed: 'debugger-cdp',
                    EscalatedToDebugger: false,
                    ErrorCode: 'domain_blocked',
                    ErrorMessage: `Page inspection on "${meta.Url}" is blocked by SensitivePageGuard policy.`,
                };
            }
        }

        return this.withDebuggerSession(tabId, async () => {
            await this.debuggerTransport.SendCommand(tabId, 'DOM.enable');
            await this.debuggerTransport.SendCommand(tabId, 'Runtime.enable');

            // 1. Evaluate INTERACTIVITYPROBE + form attribute metadata collection inside page context
            const evalExpr = `(function() {
                const REDACTED = ${JSON.stringify(REDACTED_SENTINEL)};
                const isSensitiveNode = function(node) {
                    if (!node || !node.tagName) return false;
                    const tag = String(node.tagName).toLowerCase();
                    if (tag !== 'input' && tag !== 'textarea') return false;
                    const t = String(node.getAttribute('type') || (tag === 'input' ? node.type : '') || 'text').toLowerCase();
                    if (t === 'password') return true;
                    const ac = String(node.getAttribute('autocomplete') || '').trim().toLowerCase();
                    if (ac) {
                        const toks = ac.split(/\\s+/).filter(Boolean);
                        for (let i = 0; i < toks.length; i++) {
                            if (toks[i].startsWith('cc-') || toks[i] === 'one-time-code' || toks[i] === 'current-password' || toks[i] === 'new-password') {
                                return true;
                            }
                        }
                    }
                    const combined = [
                        node.getAttribute('name') || '',
                        node.id || '',
                        node.getAttribute('aria-label') || '',
                        node.getAttribute('placeholder') || ''
                    ].join(' ').toLowerCase();
                    return /\\b(password|passcode|passphrase|one[-_]?time[-_]?code|otp|totp|2fa|mfa[-_]?code|cvv|cvc|card[-_]?number|cc[-_]?num|ssn|social[-_]?security|client[-_]?secret|api[-_]?secret|private[-_]?key|recovery[-_]?code|secret[-_]?key)\\b/.test(combined);
                };
                const safeFormName = function(node) {
                    const aria = node.getAttribute('aria-label');
                    if (aria && aria.trim()) return aria.trim();
                    const lby = node.getAttribute('aria-labelledby');
                    if (lby) {
                        const ref = document.getElementById(lby);
                        if (ref && ref.textContent && ref.textContent.trim()) return ref.textContent.trim();
                    }
                    if (node.id) {
                        const esc = node.id.replace(/["\\\\]/g, '\\\\$&');
                        const lbl = document.querySelector('label[for="' + esc + '"]');
                        if (lbl && lbl.textContent && lbl.textContent.trim()) return lbl.textContent.trim();
                    }
                    const ph = node.getAttribute('placeholder');
                    if (ph && ph.trim()) return ph.trim();
                    const ti = node.getAttribute('title');
                    if (ti && ti.trim()) return ti.trim();
                    return '';
                };
                const probeFn = ${INTERACTIVITYPROBE};
                const rawElements = probeFn().map(function(el) {
                    try {
                        if (el && el.xpath) {
                            const node = document.evaluate(el.xpath, document, null, XPathResult.FIRST_ORDERED_NODE_TYPE, null).singleNodeValue;
                            if (node && node.nodeType === 1) {
                                el.tagName = (node.tagName || '').toLowerCase();
                                const t = node.getAttribute('type') || (node.tagName === 'INPUT' ? node.type : '');
                                if (t) el.inputType = String(t).toLowerCase();
                                const ac = node.getAttribute('autocomplete');
                                if (ac) el.autocomplete = ac;
                                if (node.id) el.elementId = node.id;
                                const nm = node.getAttribute('name');
                                if (nm) el.elementName = nm;
                                if (el.tagName === 'input' || el.tagName === 'textarea' || isSensitiveNode(node)) {
                                    el.name = safeFormName(node);
                                }
                            }
                        }
                    } catch {}
                    return el;
                });
                const hasPasswordInput = document.querySelectorAll(
                    'input[type="password"], input[autocomplete~="current-password"], input[autocomplete~="new-password"], textarea[autocomplete~="current-password"], textarea[autocomplete~="new-password"]'
                ).length > 0;
                const hasOtpInput = document.querySelectorAll(
                    'input[autocomplete~="one-time-code"], textarea[autocomplete~="one-time-code"]'
                ).length > 0;
                let textContent = '';
                if (!hasPasswordInput && !hasOtpInput && document.body) {
                    if (typeof document.createTreeWalker === 'function') {
                        const parts = [];
                        const walker = document.createTreeWalker(document.body, 4);
                        let cur = walker.nextNode();
                        while (cur) {
                            const p = cur.parentElement;
                            if (p) {
                                const pt = (p.tagName || '').toLowerCase();
                                const closestField = typeof p.closest === 'function' ? p.closest('input, textarea') : null;
                                if (pt !== 'script' && pt !== 'style' && pt !== 'noscript' && !isSensitiveNode(p) && (!closestField || !isSensitiveNode(closestField))) {
                                    const chunk = (cur.nodeValue || '').trim();
                                    if (chunk) parts.push(chunk);
                                }
                            }
                            cur = walker.nextNode();
                        }
                        textContent = parts.join(' ');
                    } else {
                        textContent = document.body.innerText || '';
                    }
                    const secrets = [];
                    document.querySelectorAll('input, textarea').forEach(function(fieldEl) {
                        if (!isSensitiveNode(fieldEl)) return;
                        const val = String(fieldEl.value || '').trim();
                        if (val.length >= 4) secrets.push(val);
                    });
                    secrets.sort(function(a, b) { return b.length - a.length; });
                    for (let i = 0; i < secrets.length; i++) {
                        if (textContent.includes(secrets[i])) {
                            textContent = textContent.split(secrets[i]).join(REDACTED);
                        }
                    }
                    textContent = textContent.trim().slice(0, 12000);
                }
                return {
                    Url: window.location.href,
                    Title: document.title || '',
                    ViewportWidth: window.innerWidth || 1280,
                    ViewportHeight: window.innerHeight || 720,
                    RawElements: rawElements,
                    VisibleText: textContent,
                    HasPasswordInput: hasPasswordInput,
                    HasOtpInput: hasOtpInput
                };
            })()`;

            const evalResult = await this.debuggerTransport.SendCommand<CdpEvaluateResult<{
                Url: string;
                Title: string;
                ViewportWidth: number;
                ViewportHeight: number;
                RawElements: RawInteractiveElementWithFormMeta[];
                VisibleText: string;
                HasPasswordInput: boolean;
                HasOtpInput: boolean;
            }>>(tabId, 'Runtime.evaluate', {
                expression: evalExpr,
                returnByValue: true,
            });

            const val = evalResult?.result?.value;
            if (!val) {
                return {
                    Success: false,
                    BackendUsed: 'debugger-cdp',
                    EscalatedToDebugger: false,
                    ErrorCode: 'cdp_evaluate_failed',
                    ErrorMessage: evalResult?.exceptionDetails?.text ?? 'CDP Runtime.evaluate returned no value.',
                };
            }

            if (this.guard.IsDomainBlocked(val.Url)) {
                this.lastElementsByTab.delete(tabId);
                return {
                    Success: false,
                    BackendUsed: 'debugger-cdp',
                    EscalatedToDebugger: false,
                    ErrorCode: 'domain_blocked',
                    ErrorMessage: `Page inspection on "${val.Url}" is blocked by SensitivePageGuard policy.`,
                };
            }

            // 2. Also query DOM.getDocument({ depth: -1, pierce: true }) to extract any closed Shadow DOM
            // or cross-origin iframe interactive nodes not reachable by main-world JS
            const docTree = await this.debuggerTransport.SendCommand<CdpGetDocumentResult>(
                tabId,
                'DOM.getDocument',
                { depth: -1, pierce: true }
            );

            const rawElements = Array.isArray(val.RawElements) ? val.RawElements : [];
            const baseElements: BrowserInteractiveElement[] = rawElements.map((raw, idx) => {
                const mapped = MapRawToInteractiveElement(raw, idx) as BrowserInteractiveElement;
                if (raw.tagName) {
                    mapped.TagName = raw.tagName;
                }
                if (raw.inputType) {
                    mapped.InputType = raw.inputType;
                }
                if (raw.autocomplete) {
                    mapped.Autocomplete = raw.autocomplete;
                }
                if (raw.elementId) {
                    mapped.ElementId = raw.elementId;
                }
                if (raw.elementName) {
                    mapped.ElementName = raw.elementName;
                }
                return mapped;
            });
            const piercedExtras = docTree?.root
                ? await this.extractPiercedShadowAndFrameNodes(tabId, docTree.root, baseElements.length)
                : [];

            const isAuthOrMfa = this.guard.DetectAuthOrMfaScreen({
                Url: val.Url,
                Title: val.Title,
                VisibleText: val.VisibleText,
                HasPasswordInput: val.HasPasswordInput,
                HasOtpInput: val.HasOtpInput,
            });

            const combinedElements: BrowserInteractiveElement[] = [...baseElements, ...piercedExtras];
            const normalizedUrl = NormalizeExecutionIdentityUrl(val.Url) ?? val.Url;
            this.lastElementsByTab.set(tabId, {
                NormalizedUrl: normalizedUrl,
                Elements: combinedElements,
                IsAuthOrMfa: isAuthOrMfa,
            });

            const rawSnapshot: BrowserPageStateSnapshot = {
                Url: val.Url,
                Title: val.Title,
                Hostname: this.guard.ExtractHostname(val.Url),
                ViewportWidth: val.ViewportWidth,
                ViewportHeight: val.ViewportHeight,
                InteractiveElements: combinedElements,
                VisibleTextExcerpt: isAuthOrMfa ? '' : val.VisibleText,
                OpenGraph: {},
                SchemaOrgEntities: [],
                MetaTags: {},
                CapturedSignals: {},
                IsAuthOrMfaScreen: isAuthOrMfa,
                ActiveBackend: 'debugger-cdp',
                CapturedAtIso: new Date().toISOString(),
            };

            return {
                Success: true,
                BackendUsed: 'debugger-cdp',
                EscalatedToDebugger: false,
                Data: this.guard.SanitizePageSnapshot(rawSnapshot),
            };
        });
    }

    /**
     * Dispatches a hardware-trusted (`isTrusted: true`) mouse click via CDP `Input.dispatchMouseEvent`.
     */
    public async ClickElement(request: BrowserClickRequest): Promise<BrowserOperationResult<{
        ClickedIndex?: number;
        Selector?: string;
        Healed: boolean;
    }>> {
        if (this.isGuardBlocked(null, request.ExecutionGuard)) {
            return this.cancelledResult('ClickElement');
        }
        const tabId = await this.resolveActiveTabIdOrNull();
        if (await this.isIdentityBlocked(tabId, request.ExecutionGuard)) {
            return this.cancelledResult('ClickElement');
        }
        const preAttachDenial = await this.checkPreAttachTabSafety<{
            ClickedIndex?: number;
            Selector?: string;
            Healed: boolean;
        }>(tabId, 'ClickElement', { checkAuthOrMfa: true });
        if (preAttachDenial) {
            return preAttachDenial;
        }
        return this.withDebuggerSession(tabId!, async () => {
            if (await this.isIdentityBlocked(tabId, request.ExecutionGuard)) {
                return this.cancelledResult('ClickElement');
            }
            const liveDenial = await this.checkLiveDomSafetyInSession<{
                ClickedIndex?: number;
                Selector?: string;
                Healed: boolean;
            }>(tabId!, 'ClickElement', { checkAuthOrMfa: true });
            if (liveDenial) {
                return liveDenial;
            }
            if (await this.isIdentityBlocked(tabId, request.ExecutionGuard)) {
                return this.cancelledResult('ClickElement');
            }
            const coords = await this.resolveTargetCoordinates(tabId!, request);
            if (await this.isIdentityBlocked(tabId, request.ExecutionGuard)) {
                return this.cancelledResult('ClickElement');
            }
            if (coords?.BlockedErrorCode) {
                return {
                    Success: false,
                    BackendUsed: 'debugger-cdp',
                    EscalatedToDebugger: false,
                    ErrorCode: coords.BlockedErrorCode,
                    ErrorMessage: coords.BlockedErrorMessage,
                };
            }
            if (!coords) {
                return {
                    Success: false,
                    BackendUsed: 'debugger-cdp',
                    EscalatedToDebugger: false,
                    ErrorCode: 'element_not_found',
                    ErrorMessage: `Unable to resolve coordinates for click target (index=${request.Index ?? 'none'}, selector=${request.Selector ?? 'none'}).`,
                };
            }

            const button = request.Button ?? 'left';
            const clickCount = request.ClickCount ?? 1;

            await this.debuggerTransport.SendCommand(tabId!, 'Input.dispatchMouseEvent', {
                type: 'mouseMoved',
                x: coords.X,
                y: coords.Y,
                button: 'none',
            });
            if (await this.isIdentityBlocked(tabId, request.ExecutionGuard)) {
                return this.cancelledResult('ClickElement');
            }

            await this.debuggerTransport.SendCommand(tabId!, 'Input.dispatchMouseEvent', {
                type: 'mousePressed',
                x: coords.X,
                y: coords.Y,
                button,
                clickCount,
            });
            const cancelledDuringPress = this.isGuardBlocked(tabId, request.ExecutionGuard);

            // Preserve mouse-up cleanup whenever mousePressed has already been dispatched
            await this.debuggerTransport.SendCommand(tabId!, 'Input.dispatchMouseEvent', {
                type: 'mouseReleased',
                x: coords.X,
                y: coords.Y,
                button,
                clickCount,
            });
            if (cancelledDuringPress || (await this.isIdentityBlocked(tabId, request.ExecutionGuard))) {
                return this.cancelledResult('ClickElement');
            }

            return {
                Success: true,
                BackendUsed: 'debugger-cdp',
                EscalatedToDebugger: false,
                Data: {
                    ClickedIndex: coords.Index,
                    Selector: coords.Selector,
                    Healed: coords.Healed,
                },
            };
        });
    }

    /**
     * Focuses the target input via trusted mouse click and types text via CDP `Input.insertText` / `Input.dispatchKeyEvent`.
     */
    public async FillInput(request: BrowserFillInputRequest): Promise<BrowserOperationResult<{
        FilledIndex?: number;
        Selector?: string;
        Healed: boolean;
    }>> {
        if (this.isGuardBlocked(null, request.ExecutionGuard)) {
            return this.cancelledResult('FillInput');
        }
        const tabId = await this.resolveActiveTabIdOrNull();
        if (await this.isIdentityBlocked(tabId, request.ExecutionGuard)) {
            return this.cancelledResult('FillInput');
        }
        const preAttachDenial = await this.checkPreAttachTabSafety<{
            FilledIndex?: number;
            Selector?: string;
            Healed: boolean;
        }>(tabId, 'FillInput', { checkAuthOrMfa: true });
        if (preAttachDenial) {
            return preAttachDenial;
        }
        return this.withDebuggerSession(tabId!, async () => {
            if (await this.isIdentityBlocked(tabId, request.ExecutionGuard)) {
                return this.cancelledResult('FillInput');
            }
            const liveDenial = await this.checkLiveDomSafetyInSession<{
                FilledIndex?: number;
                Selector?: string;
                Healed: boolean;
            }>(tabId!, 'FillInput', { checkAuthOrMfa: true });
            if (liveDenial) {
                return liveDenial;
            }
            if (await this.isIdentityBlocked(tabId, request.ExecutionGuard)) {
                return this.cancelledResult('FillInput');
            }
            const coords = await this.resolveTargetCoordinates(tabId!, {
                Index: request.Index,
                Selector: request.Selector,
                ExpectedFingerprint: request.ExpectedFingerprint,
            });
            if (await this.isIdentityBlocked(tabId, request.ExecutionGuard)) {
                return this.cancelledResult('FillInput');
            }
            if (coords?.BlockedErrorCode) {
                return {
                    Success: false,
                    BackendUsed: 'debugger-cdp',
                    EscalatedToDebugger: false,
                    ErrorCode: coords.BlockedErrorCode,
                    ErrorMessage: coords.BlockedErrorMessage,
                };
            }

            if (!coords) {
                return {
                    Success: false,
                    BackendUsed: 'debugger-cdp',
                    EscalatedToDebugger: false,
                    ErrorCode: 'element_not_found',
                    ErrorMessage: `Unable to resolve coordinates for fill target (index=${request.Index ?? 'none'}, selector=${request.Selector ?? 'none'}).`,
                };
            }

            // Focus the element with a trusted click at its center
            await this.debuggerTransport.SendCommand(tabId!, 'Input.dispatchMouseEvent', {
                type: 'mousePressed',
                x: coords.X,
                y: coords.Y,
                button: 'left',
                clickCount: 1,
            });
            const cancelledDuringFocusPress = this.isGuardBlocked(tabId, request.ExecutionGuard);
            // Preserve mouse-up cleanup whenever mousePressed has already been dispatched
            await this.debuggerTransport.SendCommand(tabId!, 'Input.dispatchMouseEvent', {
                type: 'mouseReleased',
                x: coords.X,
                y: coords.Y,
                button: 'left',
                clickCount: 1,
            });
            if (cancelledDuringFocusPress || (await this.isIdentityBlocked(tabId, request.ExecutionGuard))) {
                return this.cancelledResult('FillInput');
            }

            // Clear existing value if requested (default true)
            if (request.ClearFirst !== false) {
                await this.debuggerTransport.SendCommand(tabId!, 'Runtime.evaluate', {
                    expression: `(function() {
                        const el = document.activeElement;
                        if (el && ('value' in el)) {
                            el.value = '';
                            el.dispatchEvent(new Event('input', { bubbles: true }));
                        }
                    })()`,
                });
                if (await this.isIdentityBlocked(tabId, request.ExecutionGuard)) {
                    return this.cancelledResult('FillInput');
                }
            }

            // Insert text using CDP Input.insertText
            await this.debuggerTransport.SendCommand(tabId!, 'Input.insertText', {
                text: request.Value,
            });

            if (request.PressEnter) {
                if (await this.isIdentityBlocked(tabId, request.ExecutionGuard)) {
                    return this.cancelledResult('FillInput');
                }
                await this.debuggerTransport.SendCommand(tabId!, 'Input.dispatchKeyEvent', {
                    type: 'keyDown',
                    key: 'Enter',
                    code: 'Enter',
                    windowsVirtualKeyCode: 13,
                    nativeVirtualKeyCode: 13,
                });
                const cancelledDuringKeyDown = this.isGuardBlocked(tabId, request.ExecutionGuard);
                // Preserve key-up cleanup whenever keyDown has already been dispatched
                await this.debuggerTransport.SendCommand(tabId!, 'Input.dispatchKeyEvent', {
                    type: 'keyUp',
                    key: 'Enter',
                    code: 'Enter',
                    windowsVirtualKeyCode: 13,
                    nativeVirtualKeyCode: 13,
                });
                if (cancelledDuringKeyDown || (await this.isIdentityBlocked(tabId, request.ExecutionGuard))) {
                    return this.cancelledResult('FillInput');
                }
            }

            return {
                Success: true,
                BackendUsed: 'debugger-cdp',
                EscalatedToDebugger: false,
                Data: {
                    FilledIndex: coords.Index,
                    Selector: coords.Selector,
                    Healed: coords.Healed,
                },
            };
        });
    }

    /**
     * Scrolls the page via CDP `Input.dispatchMouseEvent` (`mouseWheel`) or `Runtime.evaluate`.
     */
    public async Scroll(request: BrowserScrollRequest): Promise<BrowserOperationResult<{
        ScrollX: number;
        ScrollY: number;
    }>> {
        if (this.isGuardBlocked(null, request.ExecutionGuard)) {
            return this.cancelledResult('Scroll');
        }
        const tabId = await this.resolveActiveTabIdOrNull();
        if (await this.isIdentityBlocked(tabId, request.ExecutionGuard)) {
            return this.cancelledResult('Scroll');
        }
        const preAttachDenial = await this.checkPreAttachTabSafety<{
            ScrollX: number;
            ScrollY: number;
        }>(tabId, 'Scroll', { checkAuthOrMfa: true });
        if (preAttachDenial) {
            return preAttachDenial;
        }
        return this.withDebuggerSession(tabId!, async () => {
            if (await this.isIdentityBlocked(tabId, request.ExecutionGuard)) {
                return this.cancelledResult('Scroll');
            }
            const liveDenial = await this.checkLiveDomSafetyInSession<{
                ScrollX: number;
                ScrollY: number;
            }>(tabId!, 'Scroll', { checkAuthOrMfa: true });
            if (liveDenial) {
                return liveDenial;
            }
            const amount = request.AmountPx ?? 500;
            let deltaX = 0;
            let deltaY = 0;
            switch (request.Direction) {
                case 'down':
                    deltaY = amount;
                    break;
                case 'up':
                    deltaY = -amount;
                    break;
                case 'right':
                    deltaX = amount;
                    break;
                case 'left':
                    deltaX = -amount;
                    break;
            }

            await this.debuggerTransport.SendCommand(tabId!, 'Input.dispatchMouseEvent', {
                type: 'mouseWheel',
                x: 400,
                y: 400,
                deltaX,
                deltaY,
            });

            return {
                Success: true,
                BackendUsed: 'debugger-cdp',
                EscalatedToDebugger: false,
                Data: {
                    ScrollX: deltaX,
                    ScrollY: deltaY,
                },
            };
        });
    }

    /**
     * Renders a Coach-Mark Spotlight overlay (delegating to the Content Script DOM bridge when available,
     * or injecting via `Runtime.evaluate`).
     */
    public async HighlightElement(request: BrowserCoachMarkRequest): Promise<BrowserOperationResult<{
        HighlightId: string;
    }>> {
        if (this.isGuardBlocked(null, request.ExecutionGuard)) {
            return this.cancelledResult('HighlightElement');
        }
        const tabId = await this.resolveActiveTabIdOrNull();
        if (await this.isIdentityBlocked(tabId, request.ExecutionGuard)) {
            return this.cancelledResult('HighlightElement');
        }
        const preAttachDenial = await this.checkPreAttachTabSafety<{
            HighlightId: string;
        }>(tabId, 'HighlightElement', { checkAuthOrMfa: false });
        if (preAttachDenial) {
            return preAttachDenial;
        }
        if (this.domBridge) {
            return this.domBridge.HighlightElement(request);
        }
        const highlightId = request.HighlightId ?? `mj-cdp-coach-${Date.now()}`;
        return this.withDebuggerSession(tabId!, async () => {
            if (await this.isIdentityBlocked(tabId, request.ExecutionGuard)) {
                return this.cancelledResult('HighlightElement');
            }
            const liveDenial = await this.checkLiveDomSafetyInSession<{
                HighlightId: string;
            }>(tabId!, 'HighlightElement', { checkAuthOrMfa: false });
            if (liveDenial) {
                return liveDenial;
            }
            if (await this.isIdentityBlocked(tabId, request.ExecutionGuard)) {
                return this.cancelledResult('HighlightElement');
            }
            await this.debuggerTransport.SendCommand(tabId!, 'Runtime.evaluate', {
                expression: `(function() {
                    window.__mjLastCdpCoachMark = ${JSON.stringify({ ...request, HighlightId: highlightId })};
                })()`,
            });
            return {
                Success: true,
                BackendUsed: 'debugger-cdp',
                EscalatedToDebugger: false,
                Data: { HighlightId: highlightId },
            };
        });
    }

    /**
     * Clears active Coach-Mark Spotlight overlays.
     */
    public async ClearHighlights(
        highlightId?: string,
        executionGuard?: BrowserExecutionGuard
    ): Promise<BrowserOperationResult<{ ClearedCount: number }>> {
        if (await this.isIdentityBlocked(null, executionGuard)) {
            return this.cancelledResult('ClearHighlights');
        }
        if (this.domBridge) {
            return this.domBridge.ClearHighlights(highlightId);
        }
        return {
            Success: true,
            BackendUsed: 'debugger-cdp',
            EscalatedToDebugger: false,
            Data: { ClearedCount: 0 },
        };
    }

    /**
     * Waits for a user action via the Content Script DOM bridge.
     */
    public async WaitForUserAction(request: BrowserWaitForActionRequest): Promise<BrowserOperationResult<{
        Completed: boolean;
        TriggeredBy: string;
    }>> {
        if (await this.isIdentityBlocked(null, request.ExecutionGuard)) {
            return this.cancelledResult('WaitForUserAction');
        }
        if (this.domBridge) {
            return this.domBridge.WaitForUserAction(request);
        }
        return {
            Success: true,
            BackendUsed: 'debugger-cdp',
            EscalatedToDebugger: false,
            Data: { Completed: true, TriggeredBy: request.ActionKind },
        };
    }

    /**
     * Captures a JPEG screenshot via CDP `Page.captureScreenshot` after enforcing
     * {@link SensitivePageGuard} blocked-domain and Auth/MFA screen checks.
     */
    public async CaptureScreenshot(): Promise<BrowserOperationResult<{ Base64Jpeg: string }>> {
        const tabId = await this.getActiveTabId();
        if (this.getActiveTabMetadata) {
            const meta = await this.getActiveTabMetadata(tabId);
            if (this.guard.IsDomainBlocked(meta.Url)) {
                return {
                    Success: false,
                    BackendUsed: 'debugger-cdp',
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
                    BackendUsed: 'debugger-cdp',
                    EscalatedToDebugger: false,
                    ErrorCode: 'auth_screen_paused',
                    ErrorMessage: 'Screenshot capture is paused on login/MFA screens.',
                };
            }
        }

        return this.withDebuggerSession(tabId, async () => {
            const liveDenial = await this.checkLiveDomSafetyInSession<{ Base64Jpeg: string }>(
                tabId,
                'Screenshot capture',
                { checkAuthOrMfa: true }
            );
            if (liveDenial) {
                return liveDenial;
            }
            const res = await this.debuggerTransport.SendCommand<CdpScreenshotResult>(
                tabId,
                'Page.captureScreenshot',
                { format: 'jpeg', quality: 80 }
            );
            const data = res?.data ?? '';
            if (!data) {
                return {
                    Success: false,
                    BackendUsed: 'debugger-cdp',
                    EscalatedToDebugger: false,
                    ErrorCode: 'screenshot_empty',
                    ErrorMessage: 'CDP Page.captureScreenshot returned empty image data.',
                };
            }
            return {
                Success: true,
                BackendUsed: 'debugger-cdp',
                EscalatedToDebugger: false,
                Data: { Base64Jpeg: data },
            };
        });
    }

    /**
     * Detaches `chrome.debugger` from tracked tab(s). If a tab currently has active in-flight CDP
     * calls (`ActiveCalls > 0`), defers detach (`PendingDetach = true`) until the final in-flight
     * call completes so concurrent operations are never corrupted mid-sequence.
     */
    public async DetachDebugger(tabId?: number): Promise<void> {
        const targetTabIds = tabId !== undefined ? [tabId] : Array.from(this.tabSessions.keys());
        for (const id of targetTabIds) {
            const session = this.tabSessions.get(id);
            if (!session) {
                if (this.debuggerTransport.IsAttached(id)) {
                    await this.debuggerTransport.Detach(id);
                }
                continue;
            }
            if (session.ActiveCalls > 0) {
                session.PendingDetach = true;
                continue;
            }
            await this.detachTabNow(id);
        }
    }

    // ──────────────────────────────────────────────────────────────────────────
    // Private helpers
    // ──────────────────────────────────────────────────────────────────────────

    private async resolveActiveTabIdOrNull(): Promise<number | null> {
        try {
            return await this.getActiveTabId();
        } catch {
            return null;
        }
    }

    private isGuardBlocked(tabId: number | null, guard?: BrowserExecutionGuard): boolean {
        if (guard?.IsCancelled?.()) {
            return true;
        }
        if (guard?.ExpectedTabId !== undefined && tabId !== null && tabId !== guard.ExpectedTabId) {
            return true;
        }
        return false;
    }

    private async isIdentityBlocked(
        tabId: number | null,
        guard?: BrowserExecutionGuard
    ): Promise<boolean> {
        if (this.isGuardBlocked(tabId, guard)) {
            return true;
        }
        if (guard && (guard.ExpectedTabId !== undefined || guard.ExpectedUrl !== undefined) && tabId === null) {
            return true;
        }
        return IsExecutionIdentityBlocked({
            TabId: tabId,
            Guard: guard,
            GetActiveTabId: this.getActiveTabId,
            GetActiveTabMetadata: this.getActiveTabMetadata,
        });
    }

    private cancelledResult<TData>(operation: string): BrowserOperationResult<TData> {
        return {
            Success: false,
            BackendUsed: 'debugger-cdp',
            EscalatedToDebugger: false,
            ErrorCode: 'operation_superseded',
            ErrorMessage: `${operation} was superseded or cancelled before CDP dispatch.`,
        };
    }

    private getOrCreateTabSession(tabId: number): CdpTabSessionState {
        let session = this.tabSessions.get(tabId);
        if (!session) {
            session = {
                ActiveCalls: 0,
                IdleTimer: null,
                AttachPromise: null,
                PendingDetach: false,
            };
            this.tabSessions.set(tabId, session);
        }
        return session;
    }

    private async detachTabNow(tabId: number): Promise<void> {
        const session = this.tabSessions.get(tabId);
        if (session?.IdleTimer) {
            clearTimeout(session.IdleTimer);
            session.IdleTimer = null;
        }
        if (session) {
            session.PendingDetach = false;
            this.tabSessions.delete(tabId);
        }
        if (this.debuggerTransport.IsAttached(tabId)) {
            await this.debuggerTransport.Detach(tabId);
        }
    }

    private async detachOtherIdleTabs(activeTabId: number): Promise<void> {
        for (const [otherTabId, otherSession] of Array.from(this.tabSessions.entries())) {
            if (otherTabId === activeTabId) {
                continue;
            }
            if (otherSession.ActiveCalls === 0) {
                await this.detachTabNow(otherTabId);
            } else {
                otherSession.PendingDetach = true;
            }
        }
    }

    private async ensureTabAttached(tabId: number, session: CdpTabSessionState): Promise<void> {
        if (this.debuggerTransport.IsAttached(tabId)) {
            return;
        }
        if (!session.AttachPromise) {
            session.AttachPromise = this.debuggerTransport.Attach(tabId).finally(() => {
                session.AttachPromise = null;
            });
        }
        await session.AttachPromise;
    }

    private async withDebuggerSession<TData>(
        tabId: number,
        fn: () => Promise<BrowserOperationResult<TData>>
    ): Promise<BrowserOperationResult<TData>> {
        await this.detachOtherIdleTabs(tabId);
        const session = this.getOrCreateTabSession(tabId);
        if (session.IdleTimer) {
            clearTimeout(session.IdleTimer);
            session.IdleTimer = null;
        }
        session.ActiveCalls += 1;

        let failed = false;
        try {
            await this.ensureTabAttached(tabId, session);
            return await fn();
        } catch (err) {
            failed = true;
            session.PendingDetach = true;
            return {
                Success: false,
                BackendUsed: 'debugger-cdp',
                EscalatedToDebugger: false,
                ErrorCode: 'cdp_error',
                ErrorMessage: err instanceof Error ? err.message : String(err),
            };
        } finally {
            session.ActiveCalls = Math.max(0, session.ActiveCalls - 1);
            if (session.ActiveCalls === 0) {
                if (failed || session.PendingDetach || this.idleDetachMs <= 0) {
                    await this.detachTabNow(tabId);
                } else {
                    this.scheduleIdleDetach(tabId, session);
                }
            }
        }
    }

    private scheduleIdleDetach(tabId: number, session: CdpTabSessionState): void {
        if (session.IdleTimer) {
            clearTimeout(session.IdleTimer);
        }
        session.IdleTimer = setTimeout(() => {
            if (session.ActiveCalls === 0) {
                void this.detachTabNow(tabId);
            } else {
                session.PendingDetach = true;
            }
        }, this.idleDetachMs);
    }

    private async checkPreAttachTabSafety<TData>(
        tabId: number | null,
        operation: string,
        options: { checkAuthOrMfa: boolean }
    ): Promise<BrowserOperationResult<TData> | null> {
        if (tabId !== null && this.getActiveTabMetadata) {
            try {
                const meta = await this.getActiveTabMetadata(tabId);
                if (this.guard.IsDomainBlocked(meta.Url)) {
                    return {
                        Success: false,
                        BackendUsed: 'debugger-cdp',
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
                        BackendUsed: 'debugger-cdp',
                        EscalatedToDebugger: false,
                        ErrorCode: 'auth_screen_paused',
                        ErrorMessage: `${operation} is paused on login/MFA screens by SensitivePageGuard policy.`,
                    };
                }
            } catch {
                return {
                    Success: false,
                    BackendUsed: 'debugger-cdp',
                    EscalatedToDebugger: false,
                    ErrorCode: 'domain_blocked',
                    ErrorMessage: `${operation} blocked: unable to verify active tab safety.`,
                };
            }
        }
        if (tabId !== null && options.checkAuthOrMfa) {
            const tabEntry = this.lastElementsByTab.get(tabId);
            if (tabEntry?.IsAuthOrMfa) {
                return {
                    Success: false,
                    BackendUsed: 'debugger-cdp',
                    EscalatedToDebugger: false,
                    ErrorCode: 'auth_screen_paused',
                    ErrorMessage: `${operation} is paused on login/MFA screens by SensitivePageGuard policy.`,
                };
            }
        }
        return null;
    }

    private async checkLiveDomSafetyInSession<TData>(
        tabId: number,
        operation: string,
        options: { checkAuthOrMfa: boolean }
    ): Promise<BrowserOperationResult<TData> | null> {
        const evalRes = await this.debuggerTransport.SendCommand<
            CdpEvaluateResult<{
                Url?: string;
                Title?: string;
                HasPasswordInput?: boolean;
                HasOtpInput?: boolean;
            }>
        >(tabId, 'Runtime.evaluate', {
            expression: `(function() {
                const hasPasswordInput = document.querySelectorAll(
                    'input[type="password"], input[autocomplete~="current-password"], input[autocomplete~="new-password"], textarea[autocomplete~="current-password"], textarea[autocomplete~="new-password"]'
                ).length > 0;
                const hasOtpInput = document.querySelectorAll(
                    'input[autocomplete~="one-time-code"], textarea[autocomplete~="one-time-code"]'
                ).length > 0;
                return {
                    Url: window.location ? window.location.href : '',
                    Title: document.title || '',
                    HasPasswordInput: hasPasswordInput,
                    HasOtpInput: hasOtpInput
                };
            })()`,
            returnByValue: true,
        });
        const val = evalRes?.result?.value;
        if (!val) {
            return null;
        }
        if (val.Url && this.guard.IsDomainBlocked(val.Url)) {
            this.lastElementsByTab.delete(tabId);
            return {
                Success: false,
                BackendUsed: 'debugger-cdp',
                EscalatedToDebugger: false,
                ErrorCode: 'domain_blocked',
                ErrorMessage: `${operation} on "${val.Url}" is blocked by SensitivePageGuard policy.`,
            };
        }
        if (
            options.checkAuthOrMfa &&
            this.guard.DetectAuthOrMfaScreen({
                Url: val.Url ?? '',
                Title: val.Title ?? '',
                VisibleText: '',
                HasPasswordInput: Boolean(val.HasPasswordInput),
                HasOtpInput: Boolean(val.HasOtpInput),
            })
        ) {
            return {
                Success: false,
                BackendUsed: 'debugger-cdp',
                EscalatedToDebugger: false,
                ErrorCode: 'auth_screen_paused',
                ErrorMessage: `${operation} is paused on login/MFA screens by SensitivePageGuard policy.`,
            };
        }
        return null;
    }

    private async resolveTargetCoordinates(
        tabId: number,
        request: {
            Index?: number;
            Selector?: string;
            X?: number;
            Y?: number;
            ExpectedFingerprint?: BrowserClickRequest['ExpectedFingerprint'];
        }
    ): Promise<{
        X: number;
        Y: number;
        Index?: number;
        Selector?: string;
        Healed: boolean;
        BlockedErrorCode?: string;
        BlockedErrorMessage?: string;
    } | null> {
        if (typeof request.X === 'number' && typeof request.Y === 'number') {
            return {
                X: request.X,
                Y: request.Y,
                Index: request.Index,
                Selector: request.Selector,
                Healed: false,
            };
        }

        if (typeof request.Index === 'number') {
            const tabEntry = this.lastElementsByTab.get(tabId);
            let urlMatches = true;
            if (tabEntry && this.getActiveTabMetadata) {
                try {
                    const meta = await this.getActiveTabMetadata(tabId);
                    const liveUrl = NormalizeExecutionIdentityUrl(meta?.Url);
                    if (liveUrl && liveUrl !== tabEntry.NormalizedUrl) {
                        urlMatches = false;
                    }
                } catch {
                    urlMatches = false;
                }
            }
            const cached = urlMatches
                ? tabEntry?.Elements.find((e) => e.Index === request.Index)
                : undefined;
            if (cached && cached.BoundingBox) {
                return {
                    X: (cached.BoundingBox.XMin + cached.BoundingBox.XMax) / 2,
                    Y: (cached.BoundingBox.YMin + cached.BoundingBox.YMax) / 2,
                    Index: cached.Index,
                    Selector: cached.Selector,
                    Healed: false,
                };
            }
        }

        if (request.Selector) {
            const evalRes = await this.debuggerTransport.SendCommand<CdpEvaluateResult<{
                Found: boolean;
                X: number;
                Y: number;
                Url?: string;
                Title?: string;
                HasPasswordInput?: boolean;
                HasOtpInput?: boolean;
            }>>(tabId, 'Runtime.evaluate', {
                expression: `(function() {
                    const sel = ${JSON.stringify(request.Selector)};
                    let el = null;
                    try {
                        if (sel.startsWith('xpath=') || sel.startsWith('/')) {
                            const xpathExpr = sel.startsWith('xpath=') ? sel.slice(6) : sel;
                            el = document.evaluate(xpathExpr, document, null, XPathResult.FIRST_ORDERED_NODE_TYPE, null).singleNodeValue;
                        } else {
                            el = document.querySelector(sel);
                        }
                    } catch {
                        el = null;
                    }
                    const hasPasswordInput = document.querySelectorAll(
                        'input[type="password"], input[autocomplete~="current-password"], input[autocomplete~="new-password"], textarea[autocomplete~="current-password"], textarea[autocomplete~="new-password"]'
                    ).length > 0;
                    const hasOtpInput = document.querySelectorAll(
                        'input[autocomplete~="one-time-code"], textarea[autocomplete~="one-time-code"]'
                    ).length > 0;
                    const url = window.location ? window.location.href : '';
                    const title = document.title || '';
                    if (!el || typeof el.getBoundingClientRect !== 'function') {
                        return { Found: false, X: 0, Y: 0, Url: url, Title: title, HasPasswordInput: hasPasswordInput, HasOtpInput: hasOtpInput };
                    }
                    const rect = el.getBoundingClientRect();
                    return {
                        Found: rect.width > 0 && rect.height > 0,
                        X: rect.left + rect.width / 2,
                        Y: rect.top + rect.height / 2,
                        Url: url,
                        Title: title,
                        HasPasswordInput: hasPasswordInput,
                        HasOtpInput: hasOtpInput
                    };
                })()`,
                returnByValue: true,
            });
            const box = evalRes?.result?.value;
            if (box) {
                if (box.Url && this.guard.IsDomainBlocked(box.Url)) {
                    return {
                        X: 0,
                        Y: 0,
                        Selector: request.Selector,
                        Healed: false,
                        BlockedErrorCode: 'domain_blocked',
                        BlockedErrorMessage: `Action on "${box.Url}" is blocked by SensitivePageGuard policy.`,
                    };
                }
                if (
                    this.guard.DetectAuthOrMfaScreen({
                        Url: box.Url ?? '',
                        Title: box.Title ?? '',
                        VisibleText: '',
                        HasPasswordInput: Boolean(box.HasPasswordInput),
                        HasOtpInput: Boolean(box.HasOtpInput),
                    })
                ) {
                    return {
                        X: 0,
                        Y: 0,
                        Selector: request.Selector,
                        Healed: false,
                        BlockedErrorCode: 'auth_screen_paused',
                        BlockedErrorMessage: 'Autonomous interaction is paused on login/MFA screens by SensitivePageGuard policy.',
                    };
                }
                if (box.Found) {
                    return {
                        X: box.X,
                        Y: box.Y,
                        Selector: request.Selector,
                        Healed: false,
                    };
                }
            }
        }

        return null;
    }

    /**
     * Traverses a CDP `DOM.getDocument({ depth: -1, pierce: true })` tree to surface interactive elements
     * living inside closed Shadow DOM roots (`shadowRoots`) or cross-origin `contentDocument` subtrees,
     * resolving real viewport coordinates via `DOM.getBoxModel` (with safe undefined fallback when unavailable).
     */
    private async extractPiercedShadowAndFrameNodes(
        tabId: number,
        root: CdpDomNode,
        startIndex: number
    ): Promise<BrowserInteractiveElement[]> {
        const candidates: Array<{ Node: CdpDomNode; Tag: string; Attrs: Record<string, string> }> = [];

        const walk = (node: CdpDomNode, inShadowOrFrame: boolean): void => {
            if (inShadowOrFrame && node.nodeType === 1) {
                const tag = (node.localName || node.nodeName || '').toLowerCase();
                if (tag === 'button' || tag === 'input' || tag === 'a' || tag === 'select' || tag === 'textarea') {
                    candidates.push({
                        Node: node,
                        Tag: tag,
                        Attrs: this.parseCdpAttributes(node.attributes ?? []),
                    });
                }
            }

            if (node.shadowRoots) {
                for (const sr of node.shadowRoots) {
                    walk(sr, true);
                }
            }
            if (node.contentDocument) {
                walk(node.contentDocument, true);
            }
            if (node.children) {
                for (const child of node.children) {
                    walk(child, inShadowOrFrame);
                }
            }
        };

        walk(root, false);

        const discovered: BrowserInteractiveElement[] = [];
        let nextIndex = startIndex + 1;
        for (const item of candidates) {
            const { Node: node, Tag: tag, Attrs: attrs } = item;
            const el = new InteractiveElement() as BrowserInteractiveElement;
            el.Index = nextIndex++;
            el.Role = attrs['role'] ?? tag;
            el.Name = attrs['aria-label'] ?? attrs['name'] ?? attrs['id'] ?? tag;
            el.Selector = attrs['id'] ? `#${attrs['id']}` : `${tag}[data-cdp-backend-node="${node.backendNodeId}"]`;
            el.TagName = tag;
            if (attrs['type']) {
                el.InputType = attrs['type'].toLowerCase();
            }
            if (attrs['autocomplete']) {
                el.Autocomplete = attrs['autocomplete'];
            }
            if (attrs['id']) {
                el.ElementId = attrs['id'];
            }
            if (attrs['name']) {
                el.ElementName = attrs['name'];
            }
            if (attrs['value'] !== undefined) {
                el.Value = attrs['value'];
            }
            el.Disabled = 'disabled' in attrs;
            const box = await this.resolvePiercedNodeBoxModel(tabId, node.backendNodeId);
            if (box) {
                el.BoundingBox = box;
            }
            discovered.push(el);
        }

        return discovered;
    }

    private async resolvePiercedNodeBoxModel(
        tabId: number,
        backendNodeId: number
    ): Promise<BoundingBox | undefined> {
        if (!Number.isFinite(backendNodeId) || backendNodeId <= 0) {
            return undefined;
        }
        try {
            const res = await this.debuggerTransport.SendCommand<CdpBoxModelResult>(
                tabId,
                'DOM.getBoxModel',
                { backendNodeId }
            );
            const quad = res?.model?.border ?? res?.model?.content;
            if (!Array.isArray(quad) || quad.length < 8) {
                return undefined;
            }
            const xs = [quad[0], quad[2], quad[4], quad[6]];
            const ys = [quad[1], quad[3], quad[5], quad[7]];
            const xMin = Math.round(Math.min(...xs));
            const xMax = Math.round(Math.max(...xs));
            const yMin = Math.round(Math.min(...ys));
            const yMax = Math.round(Math.max(...ys));
            if (xMax <= xMin || yMax <= yMin) {
                return undefined;
            }
            const box = new BoundingBox();
            box.XMin = xMin;
            box.YMin = yMin;
            box.XMax = xMax;
            box.YMax = yMax;
            return box;
        } catch {
            return undefined;
        }
    }

    private parseCdpAttributes(flatAttrs: string[]): Record<string, string> {
        const map: Record<string, string> = {};
        for (let i = 0; i < flatAttrs.length; i += 2) {
            const name = flatAttrs[i];
            const val = flatAttrs[i + 1] ?? '';
            if (name) {
                map[name.toLowerCase()] = val;
            }
        }
        return map;
    }
}
