import { chromium, Browser, BrowserContext, Page, Route } from 'playwright';
import type { ComponentTarget } from '@memberjunction/react-linter';
import { BROWSER_LAUNCH_ARGS, DISABLE_WEBRTC_SCRIPT, NetworkAccessMode, NetworkAllowlist, RedactUrl } from './network-policy';
import { AllowlistProxy } from './network-proxy';

/** Environment-variable fallbacks for attaching to an existing browser. */
const CONNECT_ENV_VAR = 'MJ_REACT_TEST_HARNESS_CONNECT';
const REUSE_CONTEXT_ENV_VAR = 'MJ_REACT_TEST_HARNESS_REUSE_CONTEXT';

export interface BrowserContextOptions {
  headless?: boolean;
  viewport?: { width: number; height: number };
  userAgent?: string;
  deviceScaleFactor?: number;
  locale?: string;
  timezoneId?: string;

  /**
   * Attach to an already-running browser instead of launching a new one.
   * The connect method is auto-detected from the endpoint scheme:
   *   - `http(s)://…`  → Chrome DevTools Protocol (`chromium.connectOverCDP`),
   *      e.g. a real Chrome started with `--remote-debugging-port=9222`.
   *   - `ws(s)://…`    → a Playwright browser server (`chromium.connect`),
   *      e.g. one started via `chromium.launchServer()` (local pool / Docker / remote).
   * Falls back to the `MJ_REACT_TEST_HARNESS_CONNECT` env var when unset.
   * When attaching, `headless` is ignored — the external browser already decided.
   */
  connect?: string;

  /**
   * Disambiguate the connect method. A raw CDP websocket also uses `ws://`, which
   * auto-detect would treat as a Playwright server; set `'cdp'` to force CDP.
   * Defaults to `'auto'` (scheme-based detection).
   */
  connectType?: 'cdp' | 'server' | 'auto';

  /**
   * When attached, reuse the running browser's existing default context so its
   * cookies / auth / session are shared (the point of attaching to YOUR browser),
   * instead of creating a fresh isolated context. Defaults to false. Falls back to
   * the `MJ_REACT_TEST_HARNESS_REUSE_CONTEXT` env var (`1`/`true`/`yes`).
   *
   * Note: this breaks per-test isolation — parallel harness instances would share
   * one context. Viewport/locale/userAgent options are ignored when reusing a
   * context (they only apply to contexts the harness creates).
   *
   * A reused context is NOT a network sandbox: only the pages the harness opens are routed,
   * and the context gets neither the allowlisting proxy nor the context-wide route, because
   * both would filter the user's own tabs. A popup a component opens is not routed at all.
   * Use it for debugging trusted components only, never for generated code.
   */
  reuseExistingContext?: boolean;

  /**
   * What the test page may reach on the network. Defaults to `'allowlist'`: only the origins of
   * the runtime and component-library CDN URLs (fallbacks included), plus `allowedNetworkHosts`.
   * Requests anywhere else are aborted and reported, WebSockets are closed, service workers are
   * blocked, WebRTC is removed, and a context the harness creates sends its traffic through an
   * allowlisting proxy that refuses what routing never sees. `'unrestricted'` turns all of it off;
   * use it only for local debugging, never for generated code.
   */
  networkAccess?: NetworkAccessMode;

  /**
   * Extra hosts the test page may reach. A URL allows its origin only; a bare host name allows
   * that host on any port, and 'host:port' that port only.
   */
  allowedNetworkHosts?: string[];

  /**
   * Target MJ component contract (`'legacy'` for MJ 6.2 hosts; `'displays'` for MJ 6.3+ hosts).
   * When `'legacy'` and `networkAccess` is omitted, defaults `networkAccess` to `'unrestricted'`
   * to preserve MJ 6.2 harness behavior. Defaults to `'displays'`.
   */
  Target?: ComponentTarget;
}

/**
 * Decide whether a connect endpoint refers to a CDP browser or a Playwright server.
 * Pure (no I/O) so it can be unit-tested without launching a browser.
 *
 * @throws if the scheme is unrecognized and no explicit `hint` is given.
 */
export function ClassifyConnectEndpoint(
  endpoint: string,
  hint: 'cdp' | 'server' | 'auto' = 'auto'
): 'cdp' | 'server' {
  if (hint !== 'auto') {
    return hint;
  }
  if (/^wss?:\/\//i.test(endpoint)) {
    return 'server';
  }
  if (/^https?:\/\//i.test(endpoint)) {
    return 'cdp';
  }
  throw new Error(
    `Unrecognized connect endpoint "${endpoint}". Use http(s):// for CDP ` +
    `or ws(s):// for a Playwright server, or set connectType explicitly.`
  );
}

export class BrowserManager {
  private browser: Browser | null = null;
  private context: BrowserContext | null = null;
  private page: Page | null = null;
  /** True when we attached to an external browser rather than launching one. */
  private connected = false;
  /** True when WE created the context (so close() is allowed to close it). */
  private ownsContext = false;
  /** Hosts the test page may reach, shared by every page this manager opens. */
  private readonly network: NetworkAllowlist;
  /** The requests each page tried that the allowlist refused, as redacted URLs. */
  private readonly blockedByPage = new WeakMap<Page, string[]>();
  /** Origins one page alone may reach, such as the URL {@link NavigateTo} was asked to open. */
  private readonly allowedByPage = new WeakMap<Page, NetworkAllowlist>();
  /**
   * Every origin any page alone was allowed. The proxy cannot tell pages apart, so it allows these
   * for all of them; routing still keeps each to its own page.
   */
  private readonly allowedForSomePage = new NetworkAllowlist();
  /** The allowlisting proxy of a context the harness created, while it is open. */
  private proxy: AllowlistProxy | null = null;

  constructor(private options: BrowserContextOptions = {}) {
    this.options = {
      headless: true,
      viewport: { width: 1280, height: 720 },
      ...options
    };
    this.network = new NetworkAllowlist(this.options.allowedNetworkHosts ?? []);
  }

  /**
   * True unless network filtering is disabled. Under `Target: 'legacy'`, defaults to `'unrestricted'`
   * when `networkAccess` is not explicitly specified, preserving MJ 6.2 harness behavior.
   */
  private get filtersNetwork(): boolean {
    const effectiveMode: NetworkAccessMode =
      this.options.networkAccess ?? (this.options.Target === 'legacy' ? 'unrestricted' : 'allowlist');
    return effectiveMode !== 'unrestricted';
  }

  /** Let the test page reach the host of each URL (runtime and library CDN URLs). */
  AllowNetworkUrls(urls: readonly string[]): void {
    this.network.AllowUrls(urls);
  }

  /** Let `page` alone reach the origin of each URL; other pages keep the shared allowlist. */
  AllowNetworkUrlsForPage(page: Page, urls: readonly string[]): void {
    const allowlist = this.allowedByPage.get(page) ?? new NetworkAllowlist();
    allowlist.AllowUrls(urls);
    this.allowedByPage.set(page, allowlist);
    this.allowedForSomePage.AllowUrls(urls);
  }

  /**
   * The requests the proxy refused, oldest first, as origin + path. These bypassed request routing
   * (a Speculation Rules prefetch, a WebRTC TURN connection), so no page is known for them, and
   * they can include the browser's own background traffic.
   */
  GetProxyBlockedRequests(): string[] {
    return this.proxy?.BlockedRequests ?? [];
  }

  /** The requests `page` tried that were blocked, as origin + path (query strings dropped). */
  GetBlockedRequests(page: Page): string[] {
    return [...(this.blockedByPage.get(page) ?? [])];
  }

  /** Creates a context the harness owns: with the filter on, its traffic goes through the proxy. */
  private async createContext(browser: Browser): Promise<BrowserContext> {
    if (!this.filtersNetwork) {
      return browser.newContext(this.contextOptions());
    }
    this.proxy = new AllowlistProxy(url => this.network.IsAllowed(url) || this.allowedForSomePage.IsAllowed(url));
    await this.proxy.Start();
    // Chromium sends loopback traffic around a proxy unless told otherwise; '<-loopback>' says so.
    return browser.newContext({ ...this.contextOptions(), proxy: { server: this.proxy.Server, bypass: '<-loopback>' } });
  }

  /** Options applied when the harness creates its own browser context. */
  private contextOptions() {
    return {
      viewport: this.options.viewport,
      userAgent: this.options.userAgent,
      deviceScaleFactor: this.options.deviceScaleFactor,
      locale: this.options.locale,
      timezoneId: this.options.timezoneId,
      // A service worker's requests bypass request routing, so none may be registered.
      serviceWorkers: this.filtersNetwork ? 'block' as const : 'allow' as const
    };
  }

  /**
   * Context-wide guards for a context the harness created: the WebRTC script reaches every page
   * in it, popups included, and the route catches requests no page route sees. Never installed on
   * a reused external context, where they would act on the user's own tabs.
   */
  private async guardContext(context: BrowserContext): Promise<void> {
    if (!this.filtersNetwork) {
      return;
    }
    await context.addInitScript(DISABLE_WEBRTC_SCRIPT);
    await context.route('**/*', route => this.routeRequest(route, null));
    await context.routeWebSocket(/.*/, ws => ws.close({ code: 1008, reason: 'Blocked by test harness network policy' }));
  }

  /** Opens a page whose requests go through the allowlist, recording what it refuses. */
  private async openPage(): Promise<Page> {
    const page = await this.context!.newPage();
    if (this.filtersNetwork) {
      this.blockedByPage.set(page, []);
      if (!this.ownsContext) {
        // A reused context has no context-wide script, so the page gets its own.
        await page.addInitScript(DISABLE_WEBRTC_SCRIPT);
      }
      await page.route('**/*', route => this.routeRequest(route, page));
      await page.routeWebSocket(/.*/, ws => ws.close({ code: 1008, reason: 'Blocked by test harness network policy' }));
    }
    return page;
  }

  /**
   * Lets an allowed request through and aborts any other, recording it for the page it came from.
   * The context-wide route passes no page, so it looks the page up from the request's frame.
   */
  private async routeRequest(route: Route, page: Page | null): Promise<void> {
    const url = route.request().url();
    const owner = page ?? this.harnessPageOf(route);
    const allowed = this.network.IsAllowed(url) || (owner !== null && this.allowedByPage.get(owner)?.IsAllowed(url) === true);
    if (!allowed && owner) {
      this.blockedByPage.get(owner)?.push(RedactUrl(url));
    }
    try {
      await (allowed ? route.fallback() : route.abort('blockedbyclient'));
    } catch {
      // The page or context closed while the request was paused; nothing is left to route.
    }
  }

  /** The harness page a request came from, or null for a request no harness page owns. */
  private harnessPageOf(route: Route): Page | null {
    try {
      const page = route.request().frame().page();
      return this.blockedByPage.has(page) ? page : null;
    } catch {
      // Playwright throws when the request has no frame, as for a service worker's.
      return null;
    }
  }

  /** Resolve whether to reuse the existing context (option → env-var fallback). */
  private shouldReuseExistingContext(): boolean {
    if (this.options.reuseExistingContext !== undefined) {
      return this.options.reuseExistingContext;
    }
    const raw = (process.env[REUSE_CONTEXT_ENV_VAR] ?? '').toLowerCase();
    return raw === '1' || raw === 'true' || raw === 'yes';
  }

  async Initialize(): Promise<void> {
    if (this.browser) {
      return;
    }

    const endpoint = this.options.connect ?? process.env[CONNECT_ENV_VAR];

    if (endpoint) {
      const method = ClassifyConnectEndpoint(endpoint, this.options.connectType);
      this.browser = method === 'server'
        ? await chromium.connect(endpoint)
        : await chromium.connectOverCDP(endpoint);
      this.connected = true;
    } else {
      this.browser = await chromium.launch({
        headless: this.options.headless,
        args: this.filtersNetwork ? [...BROWSER_LAUNCH_ARGS] : []
      });
      this.connected = false;
    }

    if (this.connected && this.shouldReuseExistingContext()) {
      // CDP connections always expose at least the default context; a freshly
      // started Playwright server has none, so fall back to creating one.
      const existing = this.browser.contexts();
      if (existing.length > 0) {
        this.context = existing[0];
        this.ownsContext = false;
      } else {
        this.context = await this.createContext(this.browser);
        this.ownsContext = true;
      }
    } else {
      this.context = await this.createContext(this.browser);
      this.ownsContext = true;
    }

    if (this.ownsContext) {
      await this.guardContext(this.context);
    }
    this.page = await this.openPage();
  }

  /** @deprecated Use {@link Initialize}. */
  async initialize(): Promise<void> {
    return this.Initialize();
  }

  async GetPage(): Promise<Page> {
    if (!this.context) {
      await this.Initialize();
    }
    // Always create a fresh page for each test to ensure isolation
    // This prevents issues with page.exposeFunction being called multiple times
    // and ensures each test harness instance has its own clean page
    return this.openPage();
  }

  /** @deprecated Use {@link GetPage}. */
  async getPage(): Promise<Page> {
    return this.GetPage();
  }

  /** Opens a fresh page at `url`. The page alone may reach that URL's origin. */
  async NavigateTo(url: string): Promise<void> {
    const page = await this.GetPage();
    this.AllowNetworkUrlsForPage(page, [url]);
    await page.goto(url);
  }

  /**
   * Closes a page from {@link GetPage}. Its routes are removed first, so a request still paused
   * in them is dropped rather than failing once the page is gone.
   */
  async ClosePage(page: Page): Promise<void> {
    await page.unrouteAll({ behavior: 'ignoreErrors' }).catch(() => {});
    await page.close();
  }

  /** @deprecated Use {@link NavigateTo}. */
  async navigateTo(url: string): Promise<void> {
    return this.NavigateTo(url);
  }

  async EvaluateInPage<T>(fn: (...args: any[]) => T, ...args: any[]): Promise<T> {
    const page = await this.GetPage();
    return await page.evaluate(fn, ...args);
  }

  /** @deprecated Use {@link EvaluateInPage}. */
  async evaluateInPage<T>(fn: (...args: any[]) => T, ...args: any[]): Promise<T> {
    return this.EvaluateInPage(fn, ...args);
  }

  async WaitForSelector(selector: string, options?: { timeout?: number }): Promise<void> {
    const page = await this.GetPage();
    await page.waitForSelector(selector, options);
  }

  /** @deprecated Use {@link WaitForSelector}. */
  async waitForSelector(selector: string, options?: { timeout?: number }): Promise<void> {
    return this.WaitForSelector(selector, options);
  }

  async Screenshot(path?: string): Promise<Buffer> {
    const page = await this.GetPage();
    return await page.screenshot({ path });
  }

  /** @deprecated Use {@link Screenshot}. */
  async screenshot(path?: string): Promise<Buffer> {
    return this.Screenshot(path);
  }

  async GetContent(): Promise<string> {
    const page = await this.GetPage();
    return await page.content();
  }

  /** @deprecated Use {@link GetContent}. */
  async getContent(): Promise<string> {
    return this.GetContent();
  }

  async Close(): Promise<void> {
    if (this.page) {
      // Always close pages we opened. Swallow errors — the page may already be
      // gone (e.g. the external browser closed it) and that must not mask cleanup.
      await this.page.close().catch(() => {});
      this.page = null;
    }
    if (this.context) {
      // Only close a context WE created. Never tear down a reused/shared context
      // belonging to the attached browser (it may hold the user's other tabs).
      if (this.ownsContext) {
        await this.context.close().catch(() => {});
      }
      this.context = null;
    }
    if (this.proxy) {
      await this.proxy.Stop();
      this.proxy = null;
    }
    if (this.browser) {
      // Only close browsers WE launched. When attached, leave the external
      // browser/server running — its lifecycle belongs to whoever started it.
      // The Playwright client connection is released on process exit or when
      // the caller drops this harness.
      if (!this.connected) {
        await this.browser.close().catch(() => {});
      }
      this.browser = null;
    }
  }

  /** @deprecated Use {@link Close}. */
  async close(): Promise<void> {
    return this.Close();
  }

  async Reload(): Promise<void> {
    const page = await this.GetPage();
    await page.reload();
  }

  /** @deprecated Use {@link Reload}. */
  async reload(): Promise<void> {
    return this.Reload();
  }

  async WaitForLoadState(state: 'load' | 'domcontentloaded' | 'networkidle' = 'load'): Promise<void> {
    const page = await this.GetPage();
    await page.waitForLoadState(state);
  }

  /** @deprecated Use {@link WaitForLoadState}. */
  async waitForLoadState(state: 'load' | 'domcontentloaded' | 'networkidle' = 'load'): Promise<void> {
    return this.WaitForLoadState(state);
  }
}