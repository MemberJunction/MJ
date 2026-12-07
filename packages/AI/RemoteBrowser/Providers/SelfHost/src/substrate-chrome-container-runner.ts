import {
    ChromeContainerAcquireOptions,
    ChromeContainerHandle,
    IChromeContainerRunner,
} from './chrome-container-runner';

/** Configuration for {@link SubstrateChromeContainerRunner}. */
export interface SubstrateChromeContainerRunnerOptions {
    /** Base URL of `ate-api-server` (e.g. `http://127.0.0.1:8080`). */
    ateApiBaseUrl?: string;
    /** Base URL of `atenet-router` exposing CDP WebSocket / HTTP CONNECT tunneling. */
    ateRouterBaseUrl?: string;
    /** Substrate atespace for headless Chromium actors. Defaults to `'mj-browser'`. */
    atespace?: string;
    /** Golden Snapshot `ActorTemplate` containing a warmed Chromium instance listening on `:9222`. */
    actorTemplateName?: string;
    /** Base URL of MJ's live-view screencast page. */
    viewerBaseUrl?: string;
    /** When true, `Release()` suspends the actor (preserving cookies/DOM/localStorage) instead of deleting it. */
    suspendOnRelease?: boolean;
    /** Optional fetch override for unit tests. */
    fetchImpl?: typeof fetch;
}

/**
 * Agent Substrate implementation of {@link IChromeContainerRunner}.
 *
 * Hydrates a warmed headless Chromium Actor from a Golden Snapshot `ActorTemplate`
 * (`mj-chromium-headless`) in `<500ms`, exposes its CDP WebSocket through `atenet-router`
 * (port `9222`), and either suspends (preserving cookies, `localStorage`, and open tabs while
 * freeing ~1 GB worker RAM) or deletes the Actor on `Release()`.
 */
export class SubstrateChromeContainerRunner implements IChromeContainerRunner {
    private readonly ateApiBaseUrl: string;
    private readonly ateRouterBaseUrl: string;
    private readonly atespace: string;
    private readonly actorTemplateName: string;
    private readonly viewerBaseUrl: string;
    private readonly suspendOnRelease: boolean;
    private readonly fetchImpl: typeof fetch;

    public constructor(options: SubstrateChromeContainerRunnerOptions = {}) {
        this.ateApiBaseUrl = (
            options.ateApiBaseUrl ??
            process.env.SUBSTRATE_ATE_API_URL ??
            'http://127.0.0.1:8080'
        ).replace(/\/+$/, '');
        this.ateRouterBaseUrl = (
            options.ateRouterBaseUrl ??
            process.env.SUBSTRATE_ATE_ROUTER_URL ??
            'http://127.0.0.1:8000'
        ).replace(/\/+$/, '');
        this.atespace = options.atespace ?? process.env.SUBSTRATE_BROWSER_ATESPACE ?? 'mj-browser';
        this.actorTemplateName = options.actorTemplateName ?? 'mj-chromium-headless';
        this.viewerBaseUrl = (options.viewerBaseUrl ?? 'http://localhost:4200/remote-browser/live').replace(/\/+$/, '');
        this.suspendOnRelease = options.suspendOnRelease ?? false;
        this.fetchImpl = options.fetchImpl ?? fetch;
    }

    /** @inheritdoc */
    public async Acquire(opts: ChromeContainerAcquireOptions): Promise<ChromeContainerHandle> {
        const cfg = opts.Configuration ?? {};
        const sessionKey = typeof cfg.sessionKey === 'string' && cfg.sessionKey.trim().length > 0
            ? cfg.sessionKey.trim()
            : `chrome-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
        const actorName = this.normalizeActorName(sessionKey);
        const suspendOnRelease =
            typeof cfg.suspendOnRelease === 'boolean' ? cfg.suspendOnRelease : this.suspendOnRelease;

        // 1. Ensure Actor exists from Golden Snapshot ActorTemplate
        const getRes = await this.rpc('GetActor', { actor: { atespace: this.atespace, name: actorName } }, true);
        if (!getRes) {
            await this.rpc('CreateActor', {
                actor: {
                    metadata: { atespace: this.atespace, name: actorName },
                    actorTemplateName: this.actorTemplateName,
                    preferredFidelity: 'MEMORY',
                },
            });
        }

        // 2. Resume Actor onto a warm Worker pod
        await this.rpc('ResumeActor', { actor: { atespace: this.atespace, name: actorName } });

        const wsBase = this.ateRouterBaseUrl.replace(/^http:/i, 'ws:').replace(/^https:/i, 'wss:');
        const cdpEndpoint = `${wsBase}/devtools/browser/${this.atespace}/${actorName}`;
        const viewerUrl = `${this.viewerBaseUrl}?actor=${encodeURIComponent(`${this.atespace}/${actorName}`)}`;

        let released = false;
        return {
            CdpEndpoint: cdpEndpoint,
            ViewerUrl: viewerUrl,
            Release: async (): Promise<void> => {
                if (released) {
                    return;
                }
                released = true;
                try {
                    const method = suspendOnRelease ? 'SuspendActor' : 'DeleteActor';
                    await this.rpc(method, { actor: { atespace: this.atespace, name: actorName } }, true);
                } catch {
                    // Idempotent and non-throwing per IChromeContainerRunner contract.
                }
            },
        };
    }

    private normalizeActorName(raw: string): string {
        const safe = raw
            .toLowerCase()
            .replace(/[^a-z0-9-]/g, '-')
            .replace(/-+/g, '-')
            .replace(/^-+|-+$/g, '')
            .slice(0, 55);
        return `br-${safe || 'session'}`.slice(0, 63).replace(/-+$/g, '');
    }

    private async rpc(
        method: string,
        body: Record<string, unknown>,
        allowNotFound = false,
    ): Promise<Record<string, unknown> | null> {
        const res = await this.fetchImpl(`${this.ateApiBaseUrl}/substrate.ateapi.v1.Control/${method}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body),
        });
        if (allowNotFound && res.status === 404) {
            return null;
        }
        if (!res.ok) {
            const detail = await res.text().catch(() => '');
            throw new Error(`Substrate ${method} failed (${res.status}): ${detail}`);
        }
        const text = await res.text();
        return text ? (JSON.parse(text) as Record<string, unknown>) : {};
    }
}
