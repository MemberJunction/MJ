import { LogStatus } from '@memberjunction/core';
import { CodeExecutionParams, CodeExecutionResult } from './types';
import { ResolveExecutionLimits } from './limits';

/** Configuration for {@link SubstrateCodeExecutionBackend}. */
export interface SubstrateCodeExecutionOptions {
    /** Base URL of `atenet-router` (defaults to `process.env.SUBSTRATE_ATE_ROUTER_URL`). */
    routerBaseUrl?: string;
    /** Base URL of `ate-api-server` for lifecycle suspend/delete (defaults to `process.env.SUBSTRATE_ATE_API_URL`). */
    ateApiBaseUrl?: string;
    /** Optional bearer token for `ate-api-server` (`Authorization: Bearer <token>`). Defaults to `process.env.SUBSTRATE_ATE_API_TOKEN`. */
    ateApiToken?: string;
    /** Substrate atespace for code execution actors (defaults to `'mj-code'`). */
    atespace?: string;
    /** Golden Snapshot ActorTemplate for Python data science workloads. */
    pythonTemplateName?: string;
    /** Golden Snapshot ActorTemplate for Node runtime workloads. */
    nodeTemplateName?: string;
    /** Optional fetch override for unit tests. */
    fetchImpl?: typeof fetch;
}

/** Wire response from the in-actor kernel daemon (`POST /v1/kernel/execute`). */
interface KernelExecuteResponse {
    success: boolean;
    output?: unknown;
    logs?: string[];
    error?: string;
    errorType?: CodeExecutionResult['errorType'];
    executionTimeMs?: number;
}

/**
 * Stateful polyglot code execution backend backed by Agent Substrate Actors
 * (`mj-python-datascience` for Python and `mj-node-runtime` for stateful Node).
 *
 * Pure, stateless JavaScript stays on the `<10ms` local `isolated-vm` `WorkerPool`; this backend
 * handles `'python'` workloads and stateful sessions (`statefulSessionId`).
 *
 * **Persistence baseline**: Day-1 portable disk/workspace persistence (`DISK`/`ROOTFS` +
 * 5–10 min warm idle TTL, 15–30s cold wake) is the baseline across GKE/EKS/AKS/`kind`/arm64,
 * preserving `/workspace` files across suspend/resume without host-kernel checkpoint coupling.
 * Full RAM snapshot resume (`MEMORY`) for live in-memory kernel variables is an optional turbo
 * fast-path when supported by the cluster.
 */
export class SubstrateCodeExecutionBackend {
    private readonly routerBaseUrl: string;
    private readonly ateApiBaseUrl: string;
    private readonly ateApiToken: string | undefined;
    private readonly atespace: string;
    private readonly pythonTemplateName: string;
    private readonly nodeTemplateName: string;
    private readonly fetchImpl: typeof fetch;

    public constructor(options: SubstrateCodeExecutionOptions = {}) {
        this.routerBaseUrl = (
            options.routerBaseUrl ??
            process.env.SUBSTRATE_CODE_ROUTER_URL ??
            process.env.SUBSTRATE_ATE_ROUTER_URL ??
            ''
        ).replace(/\/+$/, '');
        this.ateApiBaseUrl = (
            options.ateApiBaseUrl ??
            process.env.SUBSTRATE_ATE_API_URL ??
            ''
        ).replace(/\/+$/, '');
        this.ateApiToken = options.ateApiToken ?? process.env.SUBSTRATE_ATE_API_TOKEN;
        this.atespace = options.atespace ?? process.env.SUBSTRATE_CODE_ATESPACE ?? 'mj-code';
        this.pythonTemplateName = options.pythonTemplateName ?? 'mj-python-datascience';
        this.nodeTemplateName = options.nodeTemplateName ?? 'mj-node-runtime';
        this.fetchImpl = options.fetchImpl ?? fetch;
    }

    /** Returns true when a Substrate router endpoint is configured. */
    public get IsConfigured(): boolean {
        return this.routerBaseUrl.length > 0;
    }

    /** Builds a deterministic DNS-1123 actor name for a code execution session. */
    public BuildActorName(language: 'javascript' | 'python', sessionId?: string): string {
        const prefix = language === 'python' ? 'py' : 'js';
        const raw = sessionId ?? `ephemeral-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
        const safe = raw
            .toLowerCase()
            .replace(/[^a-z0-9-]/g, '-')
            .replace(/-+/g, '-')
            .replace(/^-+|-+$/g, '')
            .slice(0, 50);
        return `code-${prefix}-${safe || 'session'}`.slice(0, 63).replace(/-+$/g, '');
    }

    /** Executes code inside a Substrate Golden Snapshot kernel actor via `atenet-router`. */
    public async Execute(params: CodeExecutionParams): Promise<CodeExecutionResult> {
        if (!this.IsConfigured) {
            return {
                success: false,
                error:
                    `Unsupported language '${params.language}' without SubstrateCodeExecutionBackend configured ` +
                    `(set SUBSTRATE_CODE_ROUTER_URL or SUBSTRATE_ATE_ROUTER_URL${params.statefulSessionId ? ' for statefulSessionId' : ''}).`,
                errorType: 'RUNTIME_ERROR',
            };
        }

        const resolvedLimits = ResolveExecutionLimits({
            timeoutSeconds: params.timeoutSeconds,
            memoryLimitMB: params.memoryLimitMB,
        });
        const timeoutSeconds = resolvedLimits.TimeoutSeconds ?? 30;
        const actorName = this.BuildActorName(params.language, params.statefulSessionId);
        const templateName = params.language === 'python' ? this.pythonTemplateName : this.nodeTemplateName;

        const controller = new AbortController();
        const timeoutHandle = setTimeout(() => controller.abort(), timeoutSeconds * 1000);
        const onExternalAbort = (): void => controller.abort();
        if (params.abortSignal) {
            if (params.abortSignal.aborted) {
                controller.abort();
            } else {
                params.abortSignal.addEventListener('abort', onExternalAbort, { once: true });
            }
        }

        const startMs = Date.now();
        try {
            const response = await this.fetchImpl(`${this.routerBaseUrl}/v1/kernel/execute`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'ate-target-actor': `${this.atespace}/${actorName}`,
                    'x-mj-actor-template': templateName,
                },
                body: JSON.stringify({
                    code: params.code,
                    language: params.language,
                    inputData: params.inputData,
                    timeoutSeconds,
                    memoryLimitMB: resolvedLimits.MemoryLimitMB ?? 128,
                }),
                signal: controller.signal,
            });

            if (!response.ok) {
                const detail = await response.text().catch(() => '');
                return {
                    success: false,
                    error: `Substrate kernel execution failed (${response.status} ${response.statusText}): ${detail}`,
                    errorType: 'RUNTIME_ERROR',
                    executionTimeMs: Date.now() - startMs,
                };
            }

            const payload = (await response.json()) as KernelExecuteResponse;
            LogStatus(
                `SubstrateCodeExecutionBackend: executed ${params.language} on ${this.atespace}/${actorName} ` +
                    `(success=${payload.success}, elapsed=${payload.executionTimeMs ?? Date.now() - startMs}ms)`,
            );
            return {
                success: payload.success,
                output: payload.output,
                logs: payload.logs ?? [],
                error: payload.error,
                errorType: payload.errorType,
                executionTimeMs: payload.executionTimeMs ?? Date.now() - startMs,
            };
        } catch (error) {
            const isAbort = controller.signal.aborted;
            return {
                success: false,
                error: isAbort
                    ? `Code execution timed out or was cancelled after ${timeoutSeconds}s`
                    : error instanceof Error
                      ? error.message
                      : String(error),
                errorType: isAbort ? 'TIMEOUT' : 'RUNTIME_ERROR',
                executionTimeMs: Date.now() - startMs,
            };
        } finally {
            clearTimeout(timeoutHandle);
            if (params.abortSignal) {
                params.abortSignal.removeEventListener('abort', onExternalAbort);
            }
        }
    }

    /**
     * Suspends a stateful code execution actor to free worker capacity.
     * Day-1 baseline persists `/workspace` via portable `DISK`/`ROOTFS` storage (5–10 min warm idle TTL);
     * live RAM checkpointing (`MEMORY`) is an optional turbo fast-path.
     */
    public async SuspendSession(language: 'javascript' | 'python', sessionId: string): Promise<void> {
        if (!this.ateApiBaseUrl) return;
        const actorName = this.BuildActorName(language, sessionId);
        await this.fetchImpl(`${this.ateApiBaseUrl}/substrate.ateapi.v1.Control/SuspendActor`, {
            method: 'POST',
            headers: this.buildAteApiHeaders(),
            body: JSON.stringify({ actor: { atespace: this.atespace, name: actorName } }),
        });
    }

    /** Deletes a stateful code execution actor when the owning run finishes. */
    public async DeleteSession(language: 'javascript' | 'python', sessionId: string): Promise<void> {
        if (!this.ateApiBaseUrl) return;
        const actorName = this.BuildActorName(language, sessionId);
        await this.fetchImpl(`${this.ateApiBaseUrl}/substrate.ateapi.v1.Control/DeleteActor`, {
            method: 'POST',
            headers: this.buildAteApiHeaders(),
            body: JSON.stringify({ actor: { atespace: this.atespace, name: actorName } }),
        });
    }

    private buildAteApiHeaders(): Record<string, string> {
        const headers: Record<string, string> = { 'Content-Type': 'application/json' };
        if (this.ateApiToken) {
            headers['Authorization'] = `Bearer ${this.ateApiToken}`;
        }
        return headers;
    }
}
