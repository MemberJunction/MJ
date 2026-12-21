import {
    ChromeContainerAcquireOptions,
    ChromeContainerHandle,
    IChromeContainerRunner,
} from './chrome-container-runner';

/** Configuration for {@link SubstrateChromeContainerRunner}. */
export interface SubstrateChromeContainerRunnerOptions {
    /** Base URL of `ate-api-server` (e.g. `http://127.0.0.1:8080`). */
    ateApiBaseUrl?: string;
    /** Optional bearer token for `ate-api-server` (`Authorization: Bearer <token>`). Defaults to `process.env.SUBSTRATE_ATE_API_TOKEN`. */
    ateApiToken?: string;
    /** Base URL of `atenet-router` exposing CDP WebSocket / HTTP CONNECT tunneling. */
    ateRouterBaseUrl?: string;
    /** Substrate atespace for headless Chromium actors. Defaults to `'mj-browser'`. */
    atespace?: string;
    /** Atespace containing the `ActorTemplate` referenced on `CreateActor`. Defaults to `atespace`. */
    actorTemplateAtespace?: string;
    /** `ActorTemplate` containing a Chromium instance listening on `:9222`. */
    actorTemplateName?: string;
    /** Base URL of MJ's live-view screencast page. */
    viewerBaseUrl?: string;
    /** When true, `Release()` suspends the actor (preserving browser profile/storage) instead of deleting it. */
    suspendOnRelease?: boolean;
    /** Warm idle TTL in seconds before a suspended actor is eligible for cold teardown. Defaults to `300` (5 min). */
    warmIdleTtlSeconds?: number;
    /** Optional fetch override for unit tests. */
    fetchImpl?: typeof fetch;
}

/**
 * Agent Substrate implementation of {@link IChromeContainerRunner}.
 *
 * Creates/resumes a headless Chromium Actor from an `ActorTemplate` (`mj-chromium-headless`),
 * exposes its CDP WebSocket through `atenet-router` (port `9222`), and either suspends or deletes
 * the Actor on `Release()`.
 *
 * **Persistence baseline**: Day-1 portable browser-profile persistence (`DISK`/`ROOTFS` +
 * 5–10 min warm idle TTL, 15–30s cold wake) is the baseline across GKE/EKS/AKS/`kind`/arm64,
 * preserving cookies and `localStorage` without host-kernel checkpoint coupling. Full RAM
 * snapshot resume (`MEMORY`) is an optional turbo fast-path when supported by the cluster.
 */
export class SubstrateChromeContainerRunner implements IChromeContainerRunner {
    private readonly ateApiBaseUrl: string;
    private readonly ateApiToken: string | undefined;
    private readonly ateRouterBaseUrl: string;
    private readonly atespace: string;
    private readonly actorTemplateAtespace: string;
    private readonly actorTemplateName: string;
    private readonly viewerBaseUrl: string;
    private readonly suspendOnRelease: boolean;
    private readonly warmIdleTtlSeconds: number;
    private readonly fetchImpl: typeof fetch;

    public constructor(options: SubstrateChromeContainerRunnerOptions = {}) {
        this.ateApiBaseUrl = (
            options.ateApiBaseUrl ??
            process.env.SUBSTRATE_ATE_API_URL ??
            'http://127.0.0.1:8080'
        ).replace(/\/+$/, '');
        this.ateApiToken = options.ateApiToken ?? process.env.SUBSTRATE_ATE_API_TOKEN;
        this.ateRouterBaseUrl = (
            options.ateRouterBaseUrl ??
            process.env.SUBSTRATE_ATE_ROUTER_URL ??
            'http://127.0.0.1:8000'
        ).replace(/\/+$/, '');
        this.atespace = options.atespace ?? process.env.SUBSTRATE_BROWSER_ATESPACE ?? 'mj-browser';
        this.actorTemplateAtespace = options.actorTemplateAtespace ?? this.atespace;
        this.actorTemplateName = options.actorTemplateName ?? 'mj-chromium-headless';
        this.viewerBaseUrl = (options.viewerBaseUrl ?? 'http://localhost:4200/remote-browser/live').replace(/\/+$/, '');
        this.suspendOnRelease = options.suspendOnRelease ?? false;
        this.warmIdleTtlSeconds = options.warmIdleTtlSeconds ?? 300;
        this.fetchImpl = options.fetchImpl ?? fetch;
    }

    /** Configured warm idle TTL in seconds (Day-1 baseline default: 300s / 5 min). */
    public get WarmIdleTtlSeconds(): number {
        return this.warmIdleTtlSeconds;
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

        // 1. Ensure Actor exists from ActorTemplate (aligned with api/ateapi/v1/ateapi.proto ObjectRef)
        const getRes = await this.rpc('GetActor', { actor: { atespace: this.atespace, name: actorName } }, true);
        if (!getRes) {
            await this.rpc('CreateActor', {
                actor: {
                    metadata: { atespace: this.atespace, name: actorName },
                    actorTemplate: {
                        atespace: this.actorTemplateAtespace,
                        name: this.actorTemplateName,
                    },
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
        const headers: Record<string, string> = { 'Content-Type': 'application/json' };
        if (this.ateApiToken) {
            headers['Authorization'] = `Bearer ${this.ateApiToken}`;
        }
        const res = await this.fetchImpl(`${this.ateApiBaseUrl}/substrate.ateapi.v1.Control/${method}`, {
            method: 'POST',
            headers,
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
