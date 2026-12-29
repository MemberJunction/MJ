/**
 * Playwright-based browser adapter for the Computer Use engine.
 *
 * This is the default (and currently only) concrete implementation
 * of BaseBrowserAdapter. It drives Chromium via Playwright.
 *
 * Key implementation details:
 * - Per-domain header injection via page.route() interception
 * - Screenshots returned as base64 PNG strings (no Buffer)
 * - Exhaustive action handling via discriminated union switch
 * - Proper cleanup ordering: page → context → browser
 *
 * Playwright is imported dynamically here — it's a peer dependency
 * of @memberjunction/computer-use, so the consumer controls
 * which version is installed.
 */

import { lookup as dnsLookup } from 'node:dns/promises';
import type { Browser, BrowserContext, CDPSession, Page, Route, WebSocketRoute } from 'playwright';
import { BaseBrowserAdapter } from './BaseBrowserAdapter.js';
import {
    BrowserAction,
    BrowserConfig,
    ActionExecutionResult,
    CookieEntry,
    ScreencastFrame,
    ScreencastOptions,
    AudioCaptureChunk,
    AccessibilityNode,
    ElementInfo,
    InteractiveElement,
    KeyModifier,
    ContextSeed,
} from '../types/browser.js';
import { ClassifyConnectEndpoint } from './connect-endpoint.js';
import {
    GetVisibleText,
    GetSelectionText,
    GetTitle,
    WaitForLoadState,
    GetAccessibilitySnapshot,
    QueryElement,
    EvaluateInPage,
} from './page-perception.js';
import { RetryPastDismissableOverlay } from './overlay-dismiss.js';
import {
    ExtractInteractiveElements,
    ExtractElementAtPoint,
    ClickInteractiveElement,
    TypeIntoInteractiveElement,
    SelectOptionOfInteractiveElement,
    HoverInteractiveElement,
    HoverLocator,
} from './element-extraction.js';
import { NetworkActivity } from './network-activity.js';
import { PlaywrightSelector, ResolveActionLocator } from './selector-resolution.js';
import { ClickCenter, ReadHitSelector, ResolveClickPosition } from './click-point.js';
import { NavigationGuard } from './NavigationGuard.js';
// warm-seed in-page storage helpers, shared with SharedContextBrowserAdapter.
import { StorageSnapshot, CaptureStorageInPage, RestoreStorageInPage } from './page-storage.js';

/**
 * Minimal shape of a CDP `Page.screencastFrame` event payload — only the
 * fields we consume. Playwright's `CDPSession.on('Page.screencastFrame', …)`
 * is loosely typed, so we narrow it here to stay free of `any`.
 */
interface CDPScreencastFramePayload {
    /** Base64-encoded frame image data. */
    data: string;
    /** Acknowledgement id to pass back to `Page.screencastFrameAck`. */
    sessionId: number;
    /** Frame metadata, including device-pixel dimensions. */
    metadata: {
        deviceWidth: number;
        deviceHeight: number;
    };
}

/**
 * Shape of the payload the in-page audio-capture agent sends back through the
 * `__mjAudioChunk` Playwright binding for each recorded slice. Only the fields we
 * consume are declared; the agent script and this interface must stay in sync.
 */
interface InPageAudioChunkPayload {
    /** Base64-encoded webm-Opus blob for this slice (no data URI prefix). */
    dataBase64: string;
    /** The codec/container — always `'webm-opus'` from the in-page recorder. */
    codec: 'webm-opus';
    /** Sample rate in Hz reported by the captured track (best-effort; 48000 default). */
    sampleRate: number;
    /** Channel count of the captured track (best-effort; 2 default). */
    channels: number;
}

/**
 * The in-page audio-capture agent, run BOTH via `page.addInitScript` (so it
 * re-installs on every future navigation) and `page.evaluate` (so it starts on
 * the current document). It runs in the BROWSER context — it must be fully
 * self-contained (no closure over Node values) and reference only browser
 * globals (`window`, `document`, `MediaRecorder`, `FileReader`, …).
 *
 * Responsibilities:
 *  1. Idempotent install — bails if already installed on this document.
 *  2. Find the FIRST media element (`<video>`/`<audio>`) that is actively playing,
 *     via an initial scan + a `MutationObserver` for elements added later, plus
 *     `play`/`pause` listeners so it (re)taps when playback starts/stops/swaps.
 *  3. Tap it with `element.captureStream()`, take only the audio tracks, and feed
 *     them to a `MediaRecorder({ mimeType: 'audio/webm;codecs=opus' })` at a
 *     ~250ms timeslice. Each `dataavailable` blob is base64-encoded and posted
 *     back through the `window.__mjAudioChunk` binding.
 *  4. Expose `window.__mjStopAudioCapture()` for clean teardown.
 *
 * Declared as a plain function so Playwright serializes it to source; it is never
 * invoked in the Node process.
 */
function inPageAudioCaptureAgent(): void {
    const w = window as unknown as {
        __mjAudioCaptureInstalled?: boolean;
        __mjAudioChunk?: (payload: { dataBase64: string; codec: 'webm-opus'; sampleRate: number; channels: number }) => void;
        __mjStopAudioCapture?: () => void;
    };
    if (w.__mjAudioCaptureInstalled) {
        return; // already installed on this document
    }
    w.__mjAudioCaptureInstalled = true;

    const MIME = 'audio/webm;codecs=opus';
    const TIMESLICE_MS = 250;
    let recorder: MediaRecorder | null = null;
    let tappedEl: HTMLMediaElement | null = null;
    let observer: MutationObserver | null = null;

    const post = (blob: Blob, sampleRate: number, channels: number): void => {
        const reader = new FileReader();
        reader.onloadend = () => {
            const result = typeof reader.result === 'string' ? reader.result : '';
            const comma = result.indexOf(',');
            const dataBase64 = comma >= 0 ? result.slice(comma + 1) : '';
            if (dataBase64 && typeof w.__mjAudioChunk === 'function') {
                w.__mjAudioChunk({ dataBase64, codec: 'webm-opus', sampleRate, channels });
            }
        };
        reader.readAsDataURL(blob);
    };

    const stopRecorder = (): void => {
        if (recorder && recorder.state !== 'inactive') {
            try { recorder.stop(); } catch { /* already stopped */ }
        }
        recorder = null;
        tappedEl = null;
    };

    const tap = (el: HTMLMediaElement): void => {
        if (el === tappedEl && recorder && recorder.state === 'recording') {
            return; // already tapping this element
        }
        stopRecorder();
        const captureFn = (el as unknown as { captureStream?: () => MediaStream }).captureStream;
        if (typeof captureFn !== 'function' || typeof MediaRecorder === 'undefined' || !MediaRecorder.isTypeSupported(MIME)) {
            return; // capture / opus recording not available (e.g. DRM/EME element)
        }
        let stream: MediaStream;
        try {
            stream = captureFn.call(el);
        } catch {
            return; // captureStream blocked (DRM) — leave this element untapped
        }
        const audioTracks = stream.getAudioTracks();
        if (audioTracks.length === 0) {
            return;
        }
        const settings: MediaTrackSettings = audioTracks[0].getSettings();
        const sampleRate = typeof settings.sampleRate === 'number' ? settings.sampleRate : 48000;
        const channels = typeof settings.channelCount === 'number' ? settings.channelCount : 2;
        try {
            recorder = new MediaRecorder(new MediaStream(audioTracks), { mimeType: MIME });
        } catch {
            recorder = null;
            return;
        }
        tappedEl = el;
        recorder.ondataavailable = (e: BlobEvent): void => {
            if (e.data && e.data.size > 0) {
                post(e.data, sampleRate, channels);
            }
        };
        try { recorder.start(TIMESLICE_MS); } catch { stopRecorder(); }
    };

    const playingMedia = (): HTMLMediaElement | null => {
        const all = Array.from(document.querySelectorAll('video, audio')) as HTMLMediaElement[];
        for (const el of all) {
            if (!el.paused && !el.muted && el.readyState >= 2) {
                return el;
            }
        }
        return null;
    };

    const reevaluate = (): void => {
        const el = playingMedia();
        if (el) {
            tap(el);
        } else if (recorder) {
            // The tapped element stopped playing and nothing else is — stop until the next play.
            stopRecorder();
        }
    };

    const onPlay = (): void => reevaluate();
    const onPause = (): void => reevaluate();

    const wire = (el: HTMLMediaElement): void => {
        el.addEventListener('play', onPlay);
        el.addEventListener('playing', onPlay);
        el.addEventListener('pause', onPause);
        el.addEventListener('ended', onPause);
    };

    // Initial scan + wiring of existing media elements.
    (Array.from(document.querySelectorAll('video, audio')) as HTMLMediaElement[]).forEach(wire);
    reevaluate();

    // Watch for media elements added later (SPA navigation, lazy players).
    observer = new MutationObserver((mutations) => {
        for (const m of mutations) {
            m.addedNodes.forEach((node) => {
                if (node instanceof HTMLMediaElement) {
                    wire(node);
                } else if (node instanceof HTMLElement) {
                    (Array.from(node.querySelectorAll('video, audio')) as HTMLMediaElement[]).forEach(wire);
                }
            });
        }
        reevaluate();
    });
    observer.observe(document.documentElement || document, { childList: true, subtree: true });

    w.__mjStopAudioCapture = (): void => {
        stopRecorder();
        if (observer) {
            observer.disconnect();
            observer = null;
        }
        w.__mjAudioCaptureInstalled = false;
    };
}

/** Source string of {@link inPageAudioCaptureAgent}, the form Playwright `addInitScript`/`evaluate` accept. */
const AUDIO_CAPTURE_AGENT_SOURCE = `(${inPageAudioCaptureAgent.toString()})()`;


export class PlaywrightBrowserAdapter extends BaseBrowserAdapter {
    private browser: Browser | null = null;
    private context: BrowserContext | null = null;
    private page: Page | null = null;
    private activity?: NetworkActivity;


    private config: BrowserConfig = new BrowserConfig();

    /** True when we attached to an external browser rather than launching one. */
    private connected: boolean = false;
    /** True when WE created the context (so Close() is allowed to close it). */
    private ownsContext: boolean = true;

    /** Per-domain extra headers. Key = domain, Value = headers map */
    private domainHeaders: Map<string, Record<string, string>> = new Map();
    /** Where navigation may go once {@link RestrictNavigation} is called; `null` = unrestricted. */
    private navigationPolicy: { AllowedPrivateHosts: string[] | null } | null = null;
    /** Whether the private-network route and landing check are installed. */
    private privateNetworkGuardActive = false;
    /**
     * The `about:blank` navigation the landing listener started for a blocked page. Awaited before the
     * next navigation, which it would otherwise interrupt (or be interrupted by).
     */
    private pendingBlankNavigation: Promise<void> = Promise.resolve();
    /** Whether the route interceptor has been set up */
    private routeInterceptorActive: boolean = false;

    /** Active CDP session backing a running screencast, if any. */
    private screencastSession: CDPSession | null = null;
    /** Monotonic frame counter for the current screencast session. */
    private screencastSequence: number = 0;
    /**
     * The active screencast's frame callback, retained so {@link CaptureScreencastFrame} can push an
     * immediate, on-demand frame through the same sink (e.g. for the first paint, which CDP's
     * `Page.screencastFrame` only emits on a repaint). `null` when no screencast is running.
     */
    private screencastOnFrame: ((frame: ScreencastFrame) => void) | null = null;

    /**
     * The active audio capture's chunk callback, retained so the `__mjAudioChunk`
     * Playwright binding can forward each in-page slice to it. `null` when no
     * capture is running.
     */
    private audioOnChunk: ((chunk: AudioCaptureChunk) => void) | null = null;
    /** Monotonic chunk counter for the current audio-capture session. */
    private audioSequence: number = 0;
    /** True once the `__mjAudioChunk` binding has been exposed on the page (exposed at most once). */
    private audioBindingExposed: boolean = false;

    // ─── Lifecycle ─────────────────────────────────────────

    public override async Launch(config: BrowserConfig): Promise<void> {
        if (this.browser) {
            return; // Already launched
        }

        this.config = config;

        let chromium: Awaited<typeof import('playwright')>['chromium'];
        try {
            ({ chromium } = await import('playwright'));
        } catch {
            throw new Error(
                'Playwright is required for browser automation but is not installed. ' +
                'Install it with: npm install playwright'
            );
        }

        if (config.Connect) {
            // Attach to an already-running browser. We don't own its lifecycle,
            // so Close() must not call browser.close().
            const method = ClassifyConnectEndpoint(config.Connect, config.ConnectType);
            this.browser = method === 'server'
                ? await chromium.connect(config.Connect)
                : await chromium.connectOverCDP(config.Connect);
            this.connected = true;
        } else {
            this.browser = await chromium.launch({
                headless: config.Headless,
                slowMo: config.SlowMo,
                args: config.Args,
            });
            this.connected = false;
        }

        // Decide context strategy. When attached AND ReuseExistingContext is
        // requested, reuse the running browser's first context (CDP always
        // exposes the default context; a fresh Playwright server has none).
        if (this.connected && config.ReuseExistingContext) {
            const existing = this.browser.contexts();
            if (existing.length > 0) {
                this.context = existing[0];
                this.ownsContext = false;
                // Viewport/UserAgent/InitialLocalStorage are ignored on reused
                // contexts — Playwright only honors them at newContext() time.
            } else {
                this.context = await this.createOwnContext(config);
                this.ownsContext = true;
            }
        } else {
            this.context = await this.createOwnContext(config);
            this.ownsContext = true;
        }

        this.page = await this.context.newPage();

        // Set default navigation timeout
        this.page.setDefaultNavigationTimeout(config.NavigationTimeoutMs);
        this.page.setDefaultTimeout(config.ActionTimeoutMs);
        this.activity = new NetworkActivity(this.page);
    }

    /**
     * Create a fresh BrowserContext owned by this adapter. Applies viewport,
     * user agent, and any InitialLocalStorage seed via storageState.
     */
    private async createOwnContext(config: BrowserConfig): Promise<BrowserContext> {
        // Build storageState if InitialLocalStorage is configured.
        // This pre-populates localStorage before any page loads, avoiding
        // race conditions with SPA auth SDKs that read localStorage on init.
        const storageState = config.InitialLocalStorage?.length
            ? {
                cookies: [] as { name: string; value: string; domain: string; path: string; expires: number; httpOnly: boolean; secure: boolean; sameSite: 'Strict' | 'Lax' | 'None' }[],
                origins: config.InitialLocalStorage.map(o => ({
                    origin: o.Origin,
                    localStorage: o.Entries,
                })),
            }
            : undefined;

        return this.browser!.newContext({
            viewport: {
                width: config.ViewportWidth,
                height: config.ViewportHeight,
            },
            userAgent: config.UserAgent,
            ...(storageState ? { storageState } : {}),
        });
    }

    public override async Close(): Promise<void> {
        // Tear down in reverse order: page → context → browser.
        // Ownership rules:
        //   - Always close the page we opened.
        //   - Only close the context if WE created it (ownsContext).
        //   - Only close the browser if WE launched it (!connected).
        // Swallow errors — partial cleanup must not mask the original failure.
        // Tear down any in-page audio capture first (clears local state + the recorder).
        await this.StopAudioCapture().catch(() => {});
        this.audioBindingExposed = false;
        if (this.page) {
            await this.page.close().catch(() => {});
            this.page = null;
            this.activity = undefined;
        }

        if (this.context) {
            if (this.ownsContext) {
                await this.context.close().catch(() => {});
            }
            this.context = null;
        }

        if (this.browser) {
            if (!this.connected) {
                await this.browser.close().catch(() => {});
            }
            this.browser = null;
        }

        this.connected = false;
        this.ownsContext = true;
        this.domainHeaders.clear();
        this.routeInterceptorActive = false;
    }

    // ─── Navigation ────────────────────────────────────────

    public override async Navigate(url: string): Promise<void> {
        this.requirePage();
        await this.assertNavigableAsync(url);
        await this.pendingBlankNavigation;
        const response = await this.page!.goto(url, { waitUntil: 'load', timeout: this.config.NavigationTimeoutMs });
        await this.refuseBlockedLanding(response?.url());
    }

    /**
     * Restricts where this browser may go, for a browser an agent drives (a test harness leaves it
     * unrestricted). Navigation then opens only http(s) pages and `about:blank`. With
     * `allowedPrivateHosts`, a request to a loopback, link-local or private-network host (listed ones,
     * as `host` or `host:port`, excepted) is aborted, and a main-frame navigation that lands on one (a
     * redirect) is sent back to `about:blank`. Can be called again to replace the list.
     *
     * ponytail: best effort, by hostname, for the main frame (see {@link NavigationGuard.IsPrivateNetworkHost}).
     * Gets through: names that resolve to private addresses, WebSockets, service-worker fetches, an
     * iframe whose source redirects to a private host, redirects of the page's own requests, and the
     * redirect request itself (only where it lands is refused). Real isolation is network egress rules
     * on the machine the browser runs on.
     */
    public async RestrictNavigation(allowedPrivateHosts: string[] | null): Promise<void> {
        this.navigationPolicy = { AllowedPrivateHosts: allowedPrivateHosts?.map((h) => h.trim().toLowerCase().replace(/\.$/, '')) ?? null };
        if (!allowedPrivateHosts || this.privateNetworkGuardActive) {
            return;
        }
        this.requirePage();
        this.privateNetworkGuardActive = true;
        if (!this.routeInterceptorActive) {
            await this.setupRouteInterceptor();
            this.routeInterceptorActive = true;
        }
        // The route sees a request's first URL only; a redirect's landing shows up here.
        const page = this.page!;
        page.on('framenavigated', (frame) => {
            if (frame !== page.mainFrame()) {
                return;
            }
            const landedUrl = frame.url();
            if (this.isBlockedLanding(landedUrl)) {
                this.pendingBlankNavigation = page.goto('about:blank').then(() => undefined, () => undefined);
                return;
            }
            // Syntactically public hostname (e.g. a followed link to 127.0.0.1.nip.io): check DNS resolution
            // asynchronously and navigate back to about:blank if it resolves to a private/special-use IP.
            if (this.navigationPolicy && /^https?:/i.test(landedUrl)) {
                const previousBlank = this.pendingBlankNavigation;
                this.pendingBlankNavigation = (async () => {
                    await previousBlank;
                    if (await this.isBlockedLandingAsync(landedUrl)) {
                        if (this.page === page && page.url() === landedUrl) {
                            await page.goto('about:blank');
                        }
                    }
                })().then(() => undefined, () => undefined);
            }
        });
    }

    /**
     * Refuses when a redirect landed a navigation on a blocked host, and sends the page back to
     * `about:blank`. Reads the landing from the navigation's response: the main-frame listener may
     * already have moved the page away, so `page.url()` can read `about:blank` by now.
     */
    private async refuseBlockedLanding(responseUrl: string | undefined): Promise<void> {
        const landed = responseUrl ?? this.page!.url();
        if (await this.isBlockedLandingAsync(landed)) {
            await this.pendingBlankNavigation;
            if (this.page!.url() !== 'about:blank') {
                await this.page!.goto('about:blank');
            }
            const where = /^https?:/i.test(landed) ? `${new URL(landed).host}, which is on a private network` : `a ${landed.split(':')[0]}: page`;
            throw new Error(`Navigation refused: it was redirected to ${where}.`);
        }
    }

    /** Whether a page landed somewhere the policy refuses: a scheme other than http(s), or a syntactically blocked host. */
    private isBlockedLanding(url: string): boolean {
        if (!this.navigationPolicy || /^about:blank(#|$)/i.test(url)) {
            return false;
        }
        return !/^https?:/i.test(url) || this.isBlockedPrivateHost(new URL(url));
    }

    /** Async version of {@link isBlockedLanding} that also enforces DNS-resolved private IP blocking. */
    private async isBlockedLandingAsync(url: string): Promise<boolean> {
        if (!this.navigationPolicy || /^about:blank(#|$)/i.test(url)) {
            return false;
        }
        if (!/^https?:/i.test(url)) {
            return true;
        }
        return this.isBlockedPrivateHostAsync(new URL(url));
    }

    /** Throws when the navigation policy refuses `url` (including DNS-resolved private IPs). */
    private async assertNavigableAsync(url: string): Promise<void> {
        if (!this.navigationPolicy || url.trim().toLowerCase() === 'about:blank') {
            return;
        }
        let parsed: URL;
        try {
            parsed = new URL(url);
        } catch {
            throw new Error(`Navigation refused: "${url}" is not a URL.`);
        }
        if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
            throw new Error(`Navigation refused: only http and https pages can be opened (got ${parsed.protocol}).`);
        }
        if (await this.isBlockedPrivateHostAsync(parsed)) {
            throw new Error(`Navigation refused: ${parsed.host} is on a private network.`);
        }
    }

    /** Whether `url`'s host (or `host:port`) is explicitly listed in `AllowedPrivateHosts`. */
    private isExplicitlyAllowedPrivateHost(url: URL, allowed: readonly string[]): boolean {
        const hostname = url.hostname.toLowerCase().replace(/\.$/, '');
        return allowed.includes(hostname) || allowed.includes(url.port ? `${hostname}:${url.port}` : hostname);
    }

    /** Whether the policy's syntactic private-network rule blocks this http(s) URL. */
    private isBlockedPrivateHost(url: URL): boolean {
        const allowed = this.navigationPolicy?.AllowedPrivateHosts;
        if (!allowed || !NavigationGuard.IsPrivateNetworkHost(url.hostname)) {
            return false;
        }
        return !this.isExplicitlyAllowedPrivateHost(url, allowed);
    }

    /** Whether the policy's syntactic OR DNS-resolved private-network rule blocks this http(s) URL. */
    private async isBlockedPrivateHostAsync(url: URL): Promise<boolean> {
        const allowed = this.navigationPolicy?.AllowedPrivateHosts;
        if (!allowed) {
            return false;
        }
        if (this.isExplicitlyAllowedPrivateHost(url, allowed)) {
            return false;
        }
        if (NavigationGuard.IsPrivateNetworkHost(url.hostname)) {
            return true;
        }
        const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
        if (!host) {
            return true;
        }
        // Public IP literal (already passed IsPrivateNetworkHost above) — no DNS lookup needed.
        if (NavigationGuard.IsIPLiteral(host)) {
            return false;
        }
        try {
            const records = await dnsLookup(host, { all: true });
            if (!records || records.length === 0) {
                return true;
            }
            return records.some((rec) => NavigationGuard.IsPrivateNetworkHost(rec.address));
        } catch {
            // Fail closed on DNS lookup errors so unverified/rebindable hosts cannot bypass SSRF guards.
            return true;
        }
    }

    // ─── Screenshot ────────────────────────────────────────

    public override async CaptureScreenshot(): Promise<string> {
        this.requirePage();
        const buffer = await this.page!.screenshot({ type: 'png', fullPage: false });
        return buffer.toString('base64');
    }

    // ─── Perception ────────────────────────────────────────

    /**
     * Read the visible text of the current page (the rendered text of <body>).
     * Used by consumers that need page text for agent perception without a
     * screenshot. Returns '' when no page is open (guarded, never throws on
     * a closed adapter).
     */
    // The perception surface is shared with SharedContextBrowserAdapter via
    // page-perception.ts — both adapters delegate to one implementation
    // so the suite adapter can't silently inherit no-ops, and the two can't drift.

    public override async GetVisibleText(): Promise<string> {
        return GetVisibleText(this.page);
    }

    public override async GetSelectionText(): Promise<string> {
        return GetSelectionText(this.page);
    }

    public override async GetTitle(): Promise<string> {
        return GetTitle(this.page);
    }

    public override async WaitForLoadState(
        state: 'load' | 'domcontentloaded' | 'networkidle'
    ): Promise<void> {
        return WaitForLoadState(this.page, state);
    }

    public override async GetAccessibilitySnapshot(): Promise<AccessibilityNode | null> {
        return GetAccessibilitySnapshot(this.page);
    }

    public override async EvaluateInPage<R, A>(fn: (arg: A) => R, arg: A): Promise<R | null> {
        return EvaluateInPage(this.page, fn, arg, this.config.ActionTimeoutMs);
    }

    public override async QueryElement(selector: string): Promise<ElementInfo> {
        return QueryElement(this.page, selector, this.config.ActionTimeoutMs);
    }

    /** Last extracted element list, cached so ClickElement/TypeIntoElement can resolve an index. */
    private lastInteractiveElements: InteractiveElement[] = [];

    public override async ExtractInteractiveElements(): Promise<InteractiveElement[]> {
        this.lastInteractiveElements = await ExtractInteractiveElements(this.page, this.config.ActionTimeoutMs);
        return this.lastInteractiveElements;
    }

    public override async ExtractAllInteractiveElements(): Promise<InteractiveElement[]> {
        return ExtractInteractiveElements(this.page, this.config.ActionTimeoutMs, true);
    }

    public override async ExtractElementAtPoint(x: number, y: number): Promise<InteractiveElement | null> {
        return ExtractElementAtPoint(this.page, x, y, this.config.ActionTimeoutMs);
    }

    /** Resolve an index against the last extracted list, or throw a clear error. */
    private resolveElementByIndex(index: number): InteractiveElement {
        const element = this.lastInteractiveElements.find(e => e.Index === index);
        if (!element) {
            throw new Error(`No interactive element at index ${index} (list has ${this.lastInteractiveElements.length}; re-extract before acting)`);
        }
        return element;
    }

    // ─── Failure Artifacts ─────────────────────────────────

    public override async StartTracing(): Promise<void> {
        if (!this.context) {
            return;
        }
        // DOM snapshots + screenshots so the trace viewer can replay the run;
        // sources omitted (they bloat the zip with app source, of little use here).
        await this.context.tracing.start({ screenshots: true, snapshots: true });
    }

    public override async StopTracing(path: string): Promise<boolean> {
        if (!this.context) {
            return false;
        }
        try {
            await this.context.tracing.stop({ path });
            return true;
        } catch {
            // Tracing wasn't started, or the write failed — no artifact to retain.
            return false;
        }
    }

    // ─── Screencast (CDP live viewport feed) ───────────────

    /**
     * Start a CDP-backed live screencast of the viewport.
     *
     * Obtains a CDP session via `context.newCDPSession(page)`, subscribes to
     * `Page.screencastFrame`, and for each frame decodes the payload into a
     * {@link ScreencastFrame} (with a monotonic SequenceNumber), invokes
     * `onFrame`, then acks the frame via `Page.screencastFrameAck` so Chromium
     * continues streaming. Calling start while a screencast is already running
     * is a no-op (the existing session keeps streaming).
     *
     * @param onFrame - Callback invoked with each decoded frame.
     * @param opts - Optional sizing / quality / format / frame-skip controls.
     */
    public override async StartScreencast(
        onFrame: (frame: ScreencastFrame) => void,
        opts?: ScreencastOptions
    ): Promise<void> {
        this.requirePage();
        if (this.screencastSession) {
            return; // Already streaming — don't double-subscribe.
        }

        const session = await this.context!.newCDPSession(this.page!);
        this.screencastSession = session;
        this.screencastSequence = 0;
        this.screencastOnFrame = onFrame;

        session.on('Page.screencastFrame', (payload: CDPScreencastFramePayload) => {
            const frame = new ScreencastFrame();
            frame.DataBase64 = payload.data;
            frame.Width = payload.metadata.deviceWidth;
            frame.Height = payload.metadata.deviceHeight;
            frame.SequenceNumber = this.screencastSequence++;
            onFrame(frame);

            // Ack so Chromium keeps producing frames. Best-effort — if the
            // session is detaching mid-flight, swallow the error.
            session.send('Page.screencastFrameAck', { sessionId: payload.sessionId }).catch(() => {});
        });

        await session.send('Page.startScreencast', {
            format: opts?.Format ?? 'jpeg',
            quality: opts?.Quality,
            maxWidth: opts?.MaxWidth,
            maxHeight: opts?.MaxHeight,
            everyNthFrame: opts?.EveryNthFrame,
        });
    }

    /**
     * Stop the active screencast (if any): tell Chromium to stop streaming,
     * detach the CDP session, and clear screencast state. Safe to call when no
     * screencast is running. Best-effort — teardown errors are swallowed.
     */
    public override async StopScreencast(): Promise<void> {
        const session = this.screencastSession;
        if (!session) {
            return;
        }
        this.screencastSession = null;
        this.screencastSequence = 0;
        this.screencastOnFrame = null;

        await session.send('Page.stopScreencast').catch(() => {});
        await session.detach().catch(() => {});
    }

    /**
     * Capture ONE frame on demand and push it through the active screencast's frame callback.
     *
     * CDP's `Page.screencastFrame` only fires on a viewport REPAINT, so the very first navigation (and
     * navigations to pages that paint identically) can leave the live view blank until some later change.
     * This grabs the current viewport via a screenshot (encoded to match the screencast format) and emits
     * it as the next sequence-numbered frame, so callers can force an immediate refresh right after starting
     * the stream and after a navigation settles.
     *
     * No-op (resolves) when no screencast is running or no page is open — safe to call opportunistically.
     */
    public override async CaptureScreencastFrame(): Promise<void> {
        const onFrame = this.screencastOnFrame;
        if (!onFrame || !this.page) {
            return;
        }
        // The screencast defaults to JPEG; match it so the client's `data:image/jpeg` decode succeeds.
        // Quality 60 matches the live screencast stream (keeps forced keyframes light on the wire).
        const buffer = await this.page.screenshot({ type: 'jpeg', quality: 60, fullPage: false });
        const frame = new ScreencastFrame();
        frame.DataBase64 = buffer.toString('base64');
        frame.Width = this.config.ViewportWidth;
        frame.Height = this.config.ViewportHeight;
        frame.SequenceNumber = this.screencastSequence++;
        onFrame(frame);
    }

    /**
     * Resize the active browser page's viewport in place without navigating or reloading.
     *
     * Updates {@link BrowserConfig.ViewportWidth} and {@link BrowserConfig.ViewportHeight} so subsequent
     * {@link CaptureScreencastFrame} keyframes stamp the new dimensions, and invokes Playwright's
     * `page.setViewportSize({ width, height })` when a page is currently open.
     *
     * @param width - Target viewport width in CSS pixels (must be a positive finite number).
     * @param height - Target viewport height in CSS pixels (must be a positive finite number).
     */
    public override async SetViewportSize(width: number, height: number): Promise<void> {
        const nextWidth = Math.round(width);
        const nextHeight = Math.round(height);
        if (!Number.isFinite(nextWidth) || !Number.isFinite(nextHeight) || nextWidth <= 0 || nextHeight <= 0) {
            return;
        }
        this.config.ViewportWidth = nextWidth;
        this.config.ViewportHeight = nextHeight;
        if (this.page) {
            await this.page.setViewportSize({ width: nextWidth, height: nextHeight });
        }
    }

    // ─── Audio capture (in-page tab-audio feed) ────────────

    /**
     * Start capturing the audio playing inside the browser tab and invoke
     * `onChunk` for each encoded slice.
     *
     * Mechanism (in-page, headless-safe, no OS audio device, no extension): a
     * capture agent is injected via Playwright `page.exposeBinding('__mjAudioChunk', …)`
     * + `page.addInitScript(…)`. The agent watches the DOM for `<video>` / `<audio>`
     * elements (a `MutationObserver` plus an initial scan), taps the FIRST one that
     * is actively playing with `element.captureStream()`, and feeds its audio tracks
     * to an in-page `MediaRecorder({ mimeType: 'audio/webm;codecs=opus' })` with a
     * ~250ms `timeslice`. Each `dataavailable` blob is base64-encoded and sent back
     * through the binding, which lands here and is mapped to an {@link AudioCaptureChunk}.
     * The agent restarts the recorder when the active element swaps / plays / pauses.
     *
     * Calling start while a capture is already running is a no-op (the existing
     * capture keeps feeding chunks).
     *
     * **Limitation:** only audio routed through a media ELEMENT is captured (covers
     * YouTube and most video/audio sites). Pure Web-Audio-API sound and DRM/EME
     * media (where `captureStream()` is blocked) are NOT captured — a server-side
     * virtual audio sink is the documented future path for full-fidelity / DRM audio.
     *
     * @param onChunk - Callback invoked with each captured audio chunk.
     */
    public override async StartAudioCapture(
        onChunk: (chunk: AudioCaptureChunk) => void
    ): Promise<void> {
        this.requirePage();
        if (this.audioOnChunk) {
            return; // Already capturing — don't double-tap the page.
        }
        this.audioOnChunk = onChunk;
        this.audioSequence = 0;

        await this.exposeAudioBinding();
        // Inject the agent for FUTURE navigations (survives page changes)…
        await this.page!.addInitScript(AUDIO_CAPTURE_AGENT_SOURCE);
        // …and start it on the CURRENT document, which addInitScript does not cover.
        await this.page!.evaluate(AUDIO_CAPTURE_AGENT_SOURCE).catch(() => {});
    }

    /**
     * Stop the active audio capture (if any): ask the in-page agent to tear down
     * its `MediaRecorder` + observers, and clear local capture state. Safe to call
     * when no capture is running. Best-effort — teardown errors are swallowed.
     */
    public override async StopAudioCapture(): Promise<void> {
        if (!this.audioOnChunk) {
            return;
        }
        this.audioOnChunk = null;
        this.audioSequence = 0;
        // Best-effort in-page teardown — the page may already be gone.
        if (this.page) {
            await this.page
                .evaluate(() => {
                    const stop = (window as unknown as { __mjStopAudioCapture?: () => void }).__mjStopAudioCapture;
                    if (typeof stop === 'function') {
                        stop();
                    }
                })
                .catch(() => {});
        }
    }

    /**
     * Exposes the `__mjAudioChunk` binding the in-page agent calls with each
     * recorded slice, mapping the payload to a sequence-numbered
     * {@link AudioCaptureChunk} and forwarding it to the active callback. Exposed
     * at most once per adapter (a second `exposeBinding` of the same name throws).
     */
    private async exposeAudioBinding(): Promise<void> {
        if (this.audioBindingExposed) {
            return;
        }
        this.audioBindingExposed = true;
        await this.page!.exposeBinding('__mjAudioChunk', (_source, payload: InPageAudioChunkPayload) => {
            this.emitAudioChunk(payload);
        });
    }

    /**
     * Maps one in-page {@link InPageAudioChunkPayload} to an {@link AudioCaptureChunk}
     * (stamping the monotonic sequence number) and forwards it to the active
     * callback. No-op when capture has already been stopped (a late binding call).
     *
     * @param payload The raw slice payload sent from the in-page agent.
     */
    private emitAudioChunk(payload: InPageAudioChunkPayload): void {
        const onChunk = this.audioOnChunk;
        if (!onChunk || !payload || typeof payload.dataBase64 !== 'string') {
            return;
        }
        const chunk = new AudioCaptureChunk();
        chunk.DataBase64 = payload.dataBase64;
        chunk.Codec = 'webm-opus';
        chunk.SampleRate = typeof payload.sampleRate === 'number' && payload.sampleRate > 0 ? payload.sampleRate : 48000;
        chunk.Channels = typeof payload.channels === 'number' && payload.channels > 0 ? payload.channels : 2;
        chunk.SequenceNumber = this.audioSequence++;
        onChunk(chunk);
    }

    // ─── Action Execution ──────────────────────────────────

    public override async ExecuteAction(action: BrowserAction): Promise<ActionExecutionResult> {
        this.requirePage();
        const result = new ActionExecutionResult(action);
        const startTime = performance.now();

        try {
            if (action.Type === 'Click' && !action.Selector) {
                result.HitSelector = await ReadHitSelector(this.page!, ClickCenter(action));
            }
            await this.executeActionInternal(action);
            result.Success = true;
        } catch (error) {
            result.Success = false;
            result.Error = error instanceof Error ? error.message : String(error);
        }

        result.DurationMs = performance.now() - startTime;
        return result;
    }

    /**
     * Internal action dispatch. Switches on the discriminated union Type field.
     * Each case delegates to the appropriate Playwright API.
     */
    private async executeActionInternal(action: BrowserAction): Promise<void> {
        const page = this.page!;

        switch (action.Type) {
            case 'Click': {
                if (action.Selector) {
                    // Selector path: click the matched element directly; the
                    // X/Y/BoundingBox coordinates are ignored when a selector
                    // is supplied. Modifiers (e.g. Shift-click) ride along.
                    // Ambiguous selectors are narrowed first — strict
                    // mode would otherwise throw on a multi-match.
                    const target = await ResolveActionLocator(page, action.Selector);
                    // An open popover's backdrop makes this unwinnable by waiting —
                    // the replay tier's every click comes through here.
                    await RetryPastDismissableOverlay(page, async timeout => {
                        const position = await ResolveClickPosition(target);
                        await target.click({
                            button: action.Button,
                            clickCount: action.ClickCount,
                            timeout,
                            ...(position ? { position } : {}),
                            ...(action.Modifiers?.length ? { modifiers: action.Modifiers } : {}),
                        });
                    }, this.config.ActionTimeoutMs);
                } else {
                    await this.executeClick(page, action);
                }
                break;
            }

            case 'Type': {
                if (action.Selector) {
                    // Selector path: focus the matched element, then type so that
                    // keystroke events (and any input handlers) fire naturally.
                    const target = await ResolveActionLocator(page, action.Selector);
                    if (action.ReplaceContent) {
                        await target.fill(action.Text, { timeout: this.config.ActionTimeoutMs });
                    } else {
                        await target.focus({ timeout: this.config.ActionTimeoutMs });
                        await page.keyboard.type(action.Text);
                    }
                } else {
                    await page.keyboard.type(action.Text);
                }
                break;
            }

            case 'ClickElement':
                // Element-grounded click: resolve the index to the extracted
                // element and click its locator with actionability auto-wait.
                await ClickInteractiveElement(
                    page,
                    this.resolveElementByIndex(action.Index),
                    { clickCount: action.ClickCount, button: action.Button, modifiers: action.Modifiers },
                    this.config.ActionTimeoutMs
                );
                break;

            case 'SelectOption':
                if (action.Selector) {
                    const dropdown = await ResolveActionLocator(page, action.Selector);
                    await dropdown.selectOption({ label: action.Option }, { timeout: this.config.ActionTimeoutMs });
                } else {
                    await SelectOptionOfInteractiveElement(page, this.resolveElementByIndex(action.Index), action.Option, this.config.ActionTimeoutMs);
                }
                break;

            case 'TypeIntoElement':
                await TypeIntoInteractiveElement(
                    page,
                    this.resolveElementByIndex(action.Index),
                    action.Text,
                    action.PressEnter,
                    this.config.ActionTimeoutMs
                );
                break;

            case 'HoverElement':
                if (action.Selector) {
                    await HoverLocator(await ResolveActionLocator(page, action.Selector), this.config.ActionTimeoutMs);
                } else {
                    await HoverInteractiveElement(page, this.resolveElementByIndex(action.Index), this.config.ActionTimeoutMs);
                }
                break;

            case 'Keypress':
                // Compose any structured Modifiers with the key into a single Playwright chord
                // (e.g. ControlOrMeta + a → "ControlOrMeta+a"); plain keys press as-is.
                await page.keyboard.press(this.composeChord(action.Key, action.Modifiers));
                break;

            case 'KeyDown':
                await page.keyboard.down(action.Key);
                break;

            case 'KeyUp':
                await page.keyboard.up(action.Key);
                break;

            case 'MouseMove':
                await page.mouse.move(action.X, action.Y);
                break;

            case 'MouseDown':
                // Move to the press point first so the down lands where intended, then hold the button.
                await page.mouse.move(action.X, action.Y);
                await page.mouse.down({ button: action.Button });
                break;

            case 'MouseUp':
                // Move to the release point (drag endpoint) first, then release the button.
                await page.mouse.move(action.X, action.Y);
                await page.mouse.up({ button: action.Button });
                break;

            case 'Scroll': {
                if (action.Selector) {
                    // Selector path: bring the matched element into view; the
                    // delta scroll is ignored when a selector is supplied.
                    const target = await ResolveActionLocator(page, action.Selector);
                    await target.scrollIntoViewIfNeeded({ timeout: this.config.ActionTimeoutMs });
                } else {
                    // a wheel event lands wherever the pointer is, so move
                    // it over the requested point first — that's what lets an open
                    // dropdown or inner scroll pane be scrolled instead of the page.
                    if (action.X !== undefined && action.Y !== undefined) {
                        await page.mouse.move(action.X, action.Y);
                    }
                    await page.mouse.wheel(action.DeltaX, action.DeltaY);
                }
                break;
            }

            case 'Wait':
                if (action.Selector) {
                    // Selector path: wait for the element to appear, bounded by
                    // the configured action timeout; DurationMs is ignored.
                    await page.waitForSelector(PlaywrightSelector(action.Selector), { timeout: this.config.ActionTimeoutMs });
                } else {
                    await page.waitForTimeout(action.DurationMs);
                }
                break;

            case 'Navigate':
                await this.Navigate(action.Url);
                break;

            case 'GoBack':
                await page.goBack({ waitUntil: 'load' });
                break;

            case 'GoForward':
                await page.goForward({ waitUntil: 'load' });
                break;

            case 'Refresh':
                await page.reload({ waitUntil: 'load' });
                break;

            case 'Drag':
                await this.executeDrag(page, action);
                break;

            default: {
                // Exhaustive check — TypeScript will error if a case is missing
                const _exhaustive: never = action;
                throw new Error(`Unknown browser action type: ${JSON.stringify(_exhaustive)}`);
            }
        }
    }

    /**
     * Execute a drag action. Uses bounding box centroids when provided,
     * otherwise uses raw start/end X/Y coordinates.
     *
     * Implementation: mouseDown at start → multiple intermediate mouseMove
     * steps → mouseUp at end. The intermediate steps matter because HTML5
     * drag-and-drop handlers (e.g., AG Grid column reorder) only fire
     * `dragover` once they observe sustained mouse motion.
     */
    private async executeDrag(
        page: Page,
        action: {
            StartX: number;
            StartY: number;
            EndX: number;
            EndY: number;
            StartBoundingBox?: { XMin: number; YMin: number; XMax: number; YMax: number };
            EndBoundingBox?: { XMin: number; YMin: number; XMax: number; YMax: number };
            Steps: number;
        }
    ): Promise<void> {
        let startX = action.StartX;
        let startY = action.StartY;
        let endX = action.EndX;
        let endY = action.EndY;

        if (action.StartBoundingBox) {
            startX = (action.StartBoundingBox.XMin + action.StartBoundingBox.XMax) / 2;
            startY = (action.StartBoundingBox.YMin + action.StartBoundingBox.YMax) / 2;
        }
        if (action.EndBoundingBox) {
            endX = (action.EndBoundingBox.XMin + action.EndBoundingBox.XMax) / 2;
            endY = (action.EndBoundingBox.YMin + action.EndBoundingBox.YMax) / 2;
        }

        const steps = Math.max(1, Math.floor(action.Steps || 10));

        await page.mouse.move(startX, startY);
        await page.mouse.down();
        // Playwright's `steps` option walks the mouse via N intermediate
        // moves, which is what HTML5 dnd needs to register the drag.
        await page.mouse.move(endX, endY, { steps });
        await page.mouse.up();
    }

    /**
     * Execute a click action. Uses bounding box center if available,
     * otherwise uses direct X/Y coordinates. Holds any requested keyboard
     * modifiers (e.g. Shift) for the duration of the click so modifier-clicks
     * (shift-click selection, modifier+click) relay faithfully.
     */
    private async executeClick(
        page: Page,
        action: { X: number; Y: number; BoundingBox?: { XMin: number; YMin: number; XMax: number; YMax: number }; Button: 'left' | 'right' | 'middle'; ClickCount: number; Modifiers?: KeyModifier[] }
    ): Promise<void> {
        let x = action.X;
        let y = action.Y;

        // If a bounding box is provided, click the center of it
        if (action.BoundingBox) {
            x = (action.BoundingBox.XMin + action.BoundingBox.XMax) / 2;
            y = (action.BoundingBox.YMin + action.BoundingBox.YMax) / 2;
        }

        // page.mouse.click has no `modifiers` option (only page.click does), so hold the modifiers
        // down around the coordinate click ourselves, releasing them in reverse on the way out.
        const modifiers = action.Modifiers ?? [];
        for (const modifier of modifiers) {
            await page.keyboard.down(this.resolveModifier(modifier));
        }
        try {
            await page.mouse.click(x, y, {
                button: action.Button,
                clickCount: action.ClickCount,
            });
        } finally {
            for (const modifier of [...modifiers].reverse()) {
                await page.keyboard.up(this.resolveModifier(modifier));
            }
        }
    }

    /**
     * Compose a key + optional modifiers into a single Playwright press chord (e.g.
     * `('a', ['ControlOrMeta']) → 'ControlOrMeta+a'`). Returns the bare key unchanged when no
     * modifiers are supplied, preserving existing single-key behavior.
     *
     * @param key The base key name.
     * @param modifiers Optional modifiers to prefix.
     * @returns The Playwright press string.
     */
    private composeChord(key: string, modifiers?: KeyModifier[]): string {
        if (!modifiers?.length) {
            return key;
        }
        return [...modifiers, key].join('+');
    }

    /**
     * Resolve a {@link KeyModifier} to the concrete key name `page.keyboard.down`/`up` accept.
     * `'ControlOrMeta'` is platform-dependent for chords but the standalone hold needs a concrete
     * key, so it maps to `'Meta'` on macOS and `'Control'` elsewhere.
     *
     * @param modifier The modifier to resolve.
     * @returns The concrete keyboard key name.
     */
    private resolveModifier(modifier: KeyModifier): string {
        if (modifier === 'ControlOrMeta') {
            return process.platform === 'darwin' ? 'Meta' : 'Control';
        }
        return modifier;
    }

    // ─── Auth Support ──────────────────────────────────────

    /**
     * Set extra HTTP headers for all requests to a specific domain.
     *
     * Uses Playwright's page.route() to intercept requests and inject
     * headers for matching domains. The interceptor is set up once on
     * the first call; subsequent calls just update the headers map.
     *
     * Headers are additive — calling this multiple times for the same
     * domain merges headers (later calls override conflicting keys).
     */
    public override async SetExtraHeaders(
        domain: string,
        headers: Record<string, string>
    ): Promise<void> {
        this.requirePage();

        // Merge with existing headers for this domain
        const existing = this.domainHeaders.get(domain) ?? {};
        this.domainHeaders.set(domain, { ...existing, ...headers });

        // Set up the route interceptor once
        if (!this.routeInterceptorActive) {
            await this.setupRouteInterceptor();
            this.routeInterceptorActive = true;
        }
    }

    /**
     * Set up the single route interceptor: it aborts a request the navigation policy's private-network
     * rule blocks, and otherwise adds any domain-scoped extra headers. One interceptor, because a second
     * one could run first and `continue()` past the other.
     */
    private async setupRouteInterceptor(): Promise<void> {
        // On the context, so a popup (`window.open`, `target=_blank`), a new page that a page route never
        // sees, is covered too. A context this adapter attached to is someone else's, with pages of its own
        // to leave alone, so there it covers this page only.
        const target = this.ownsContext ? this.context! : this.page!;
        await target.route('**/*', async (route: Route) => {
            const requestUrl = route.request().url();
            if (this.navigationPolicy) {
                const isAllowedScheme =
                    /^https?:/i.test(requestUrl) ||
                    /^about:blank(#|$)/i.test(requestUrl) ||
                    /^data:/i.test(requestUrl) ||
                    /^blob:/i.test(requestUrl);
                if (!isAllowedScheme) {
                    await route.abort('blockedbyclient');
                    return;
                }
                if (this.navigationPolicy.AllowedPrivateHosts && /^https?:/i.test(requestUrl)) {
                    let parsed: URL;
                    try {
                        parsed = new URL(requestUrl);
                    } catch {
                        await route.abort('blockedbyclient');
                        return;
                    }
                    if (await this.isBlockedPrivateHostAsync(parsed)) {
                        await route.abort('blockedbyclient');
                        return;
                    }
                }
            }
            const requestDomain = this.ExtractDomain(requestUrl);

            // Find matching domain headers
            const headers = this.findHeadersForDomain(requestDomain);

            if (headers) {
                // Merge extra headers with the original request headers
                const existingHeaders = route.request().headers();
                await route.continue({
                    headers: { ...existingHeaders, ...headers },
                });
            } else {
                await route.continue();
            }
        });

        // Also intercept WebSocket upgrades (`ws://` / `wss://`) when Playwright exposes `routeWebSocket`
        // so pages cannot bypass the private-network SSRF guard via WebSocket connections (SEC-27).
        if ('routeWebSocket' in target && target.routeWebSocket) {
            await target.routeWebSocket('**/*', async (ws: WebSocketRoute) => {
                const wsUrl = ws.url();
                if (this.navigationPolicy) {
                    let parsed: URL;
                    try {
                        parsed = new URL(wsUrl);
                    } catch {
                        await ws.close({ code: 1008, reason: 'Blocked by navigation policy' });
                        return;
                    }
                    const protocol = parsed.protocol.toLowerCase();
                    if (protocol !== 'ws:' && protocol !== 'wss:') {
                        await ws.close({ code: 1008, reason: 'Blocked by navigation policy' });
                        return;
                    }
                    if (this.navigationPolicy.AllowedPrivateHosts && await this.isBlockedPrivateHostAsync(parsed)) {
                        await ws.close({ code: 1008, reason: 'Blocked by navigation policy' });
                        return;
                    }
                }
                ws.connectToServer();
            });
        }
    }

    /**
     * Find headers that apply to the given domain.
     * Supports exact match and wildcard patterns (e.g., *.example.com).
     */
    private findHeadersForDomain(domain: string): Record<string, string> | undefined {
        // Check exact match first
        if (this.domainHeaders.has(domain)) {
            return this.domainHeaders.get(domain);
        }

        // Check wildcard patterns
        for (const [pattern, headers] of this.domainHeaders) {
            if (pattern === '*') {
                return headers;
            }
            if (pattern.startsWith('*.')) {
                const suffix = pattern.slice(1); // e.g., ".example.com"
                if (domain.endsWith(suffix) || domain === pattern.slice(2)) {
                    return headers;
                }
            }
        }

        return undefined;
    }

    /**
     * Add cookies to the browser context.
     * Maps our CookieEntry to Playwright's cookie format.
     */
    public override async SetCookies(cookies: CookieEntry[]): Promise<void> {
        this.requireContext();

        const playwrightCookies = cookies.map(cookie => ({
            name: cookie.Name,
            value: cookie.Value,
            domain: cookie.Domain,
            path: cookie.Path,
            secure: cookie.Secure,
            httpOnly: cookie.HttpOnly,
            sameSite: this.mapSameSite(cookie.SameSite),
            expires: cookie.Expires ?? -1,
        }));

        await this.context!.addCookies(playwrightCookies);
    }

    /**
     * Map our SameSite type to Playwright's expected format.
     */
    private mapSameSite(
        sameSite?: 'Strict' | 'Lax' | 'None'
    ): 'Strict' | 'Lax' | 'None' {
        return sameSite ?? 'Lax';
    }

    /**
     * Set localStorage entries for a specific domain.
     *
     * If the page is already on the target domain, entries are set directly
     * via page.evaluate(). If not (e.g. on about:blank before first navigation),
     * entries are deferred via page.addInitScript() so they run before page
     * scripts on the next navigation — this avoids the origin mismatch that
     * would occur from navigating to https://{domain} when the actual target
     * is a different origin (e.g. http://localhost:4201).
     */
    public override async SetLocalStorage(
        domain: string,
        entries: Record<string, string>
    ): Promise<void> {
        this.requirePage();

        const currentDomain = this.ExtractDomain(this.page!.url());
        const onTargetDomain = currentDomain === domain;

        if (onTargetDomain) {
            // Already on the right origin — set directly
            await this.page!.evaluate((items: Record<string, string>) => {
                for (const [key, value] of Object.entries(items)) {
                    localStorage.setItem(key, value);
                }
            }, entries);
        } else {
            // Not yet on the target domain (e.g. about:blank before first nav).
            // Use addInitScript so the entries are injected before page scripts
            // on the next navigation to any page — localStorage will be scoped
            // to whatever origin the browser navigates to next.
            await this.page!.addInitScript((items: Record<string, string>) => {
                for (const [key, value] of Object.entries(items)) {
                    localStorage.setItem(key, value);
                }
            }, entries);
        }
    }

    // ─── Warm-Seed Context Storage ─────────────────────────

    public override async CaptureContextSeed(origin: string): Promise<ContextSeed | null> {
        this.requirePage();
        try {
            const snap = await this.page!.evaluate(CaptureStorageInPage);
            const seed = new ContextSeed();
            seed.Origin = origin;
            seed.LocalStorage = snap.localStorage;
            if (snap.databases.length > 0) {
                seed.IndexedDB = { Databases: snap.databases };
            }
            return seed;
        } catch {
            return null;   // capture is best-effort; a failure just means no seed
        }
    }

    public override async SeedContext(seed: ContextSeed): Promise<void> {
        this.requirePage();
        const snap: StorageSnapshot = {
            localStorage: seed.LocalStorage ?? [],
            databases: seed.IndexedDB?.Databases ?? [],
        };
        if (snap.localStorage.length === 0 && snap.databases.length === 0) {
            return;
        }
        // addInitScript so the restore runs BEFORE the app's scripts on the next
        // navigation to the seed origin — the app then finds a warm cache instead
        // of cold-booting it. Restore is cold-boot-safe (deletes a DB on failure).
        await this.page!.addInitScript(RestoreStorageInPage, snap);
    }

    // ─── State ─────────────────────────────────────────────

    public override get CurrentUrl(): string {
        return this.page?.url() ?? '';
    }

    public override get IsNetworkQuiet(): boolean | undefined {
        return this.activity?.IsQuiet;
    }

    public override get IsOpen(): boolean {
        return this.browser !== null && this.browser.isConnected();
    }

    public override get ViewportWidth(): number {
        return this.config.ViewportWidth;
    }

    public override get ViewportHeight(): number {
        return this.config.ViewportHeight;
    }

    // ─── Internal Helpers ──────────────────────────────────

    /** Throw if the page hasn't been created via Launch() */
    private requirePage(): void {
        if (!this.page) {
            throw new Error(
                'Browser not launched. Call Launch() before using the adapter.'
            );
        }
    }

    /** Throw if the context hasn't been created via Launch() */
    private requireContext(): void {
        if (!this.context) {
            throw new Error(
                'Browser not launched. Call Launch() before using the adapter.'
            );
        }
    }
}
