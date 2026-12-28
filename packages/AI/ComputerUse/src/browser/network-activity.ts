import type { Frame, Page, Request } from 'playwright';

/**
 * Playwright's networkidle load state can remain satisfied across later SPA
 * actions. Observe data requests for this page only, ignoring sockets, images
 * and requests made by other workers sharing the browser.
 */
export class NetworkActivity {
    private readonly pending = new Map<Request, number>();
    private lastCompletion = -Infinity;
    // Leave time for the response to paint and for chained requests to start.
    private static readonly QUIET_MS = 350;
    // Allow slow data loads, then stop charging every settle wait for streams or lost completion events.
    private static readonly STALE_REQUEST_TTL_MS = 30_000;

    constructor(page: Page) {
        const start = (request: Request) => {
            const kind = request.resourceType();
            if (kind === 'fetch' || kind === 'xhr') this.pending.set(request, performance.now());
        };
        const complete = (request: Request) => {
            if (this.pending.delete(request)) this.lastCompletion = performance.now();
        };
        const navigate = (frame: Frame) => {
            if (frame === page.mainFrame()) this.clear();
        };
        const dispose = () => {
            page.off('request', start);
            page.off('requestfinished', complete);
            page.off('requestfailed', complete);
            page.off('framenavigated', navigate);
            page.off('close', dispose);
            this.clear();
        };
        page.on('request', start);
        page.on('requestfinished', complete);
        page.on('requestfailed', complete);
        page.on('framenavigated', navigate);
        page.on('close', dispose);
    }

    private clear(): void {
        this.pending.clear();
        this.lastCompletion = -Infinity;
    }

    public get IsQuiet(): boolean {
        const now = performance.now();
        for (const [request, started] of this.pending) {
            if (now - started >= NetworkActivity.STALE_REQUEST_TTL_MS) this.pending.delete(request);
        }
        return this.pending.size === 0 && now - this.lastCompletion >= NetworkActivity.QUIET_MS;
    }
}
