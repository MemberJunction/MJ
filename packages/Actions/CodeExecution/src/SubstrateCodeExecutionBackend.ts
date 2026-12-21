import { LogError, LogStatus } from '@memberjunction/core';
import { CodeExecutionParams, CodeExecutionResult } from './types';
import { ResolveExecutionLimits } from './limits';

/** Configuration for {@link SubstrateCodeExecutionBackend}. */
export interface SubstrateCodeExecutionOptions {
    /** Base URL of `atenet-router` (defaults to `process.env.SUBSTRATE_ATE_ROUTER_URL`). */
    routerBaseUrl?: string;
    /** Base URL of `ate-api-server` for cold-actor provisioning and lifecycle suspend/delete (defaults to `process.env.SUBSTRATE_ATE_API_URL`). */
    ateApiBaseUrl?: string;
    /** Optional bearer token for `ate-api-server` (`Authorization: Bearer <token>`). Defaults to `process.env.SUBSTRATE_ATE_API_TOKEN`. */
    ateApiToken?: string;
    /** Substrate atespace for code execution actors (defaults to `'mj-code'`). */
    atespace?: string;
    /** Atespace containing the `ActorTemplate` referenced on `CreateActor`. Defaults to `atespace`. */
    actorTemplateAtespace?: string;
    /** Golden Snapshot ActorTemplate for Python data science workloads. */
    pythonTemplateName?: string;
    /**
     * Optional custom Golden Snapshot ActorTemplate for stateful JavaScript workloads.
     * Omit unless the cluster ships a custom Node kernel workload implementing `/v1/kernel/execute`;
     * otherwise stateful JavaScript is explicitly rejected.
     */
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
 * (`mj-python-datascience` for Python; optional custom `nodeTemplateName` for stateful Node).
 *
 * Pure, stateless JavaScript stays on the `<10ms` local `isolated-vm` `WorkerPool`.
 *
 * **Lifecycle contract**:
 * - When `ateApiBaseUrl` is configured, cold actors are explicitly provisioned on demand via
 *   `Control.GetActor -> Control.CreateActor -> Control.ResumeActor` before executing code.
 *   If `ResumeActor` fails after creating a new actor, compensating `DeleteActor` runs.
 * - Ephemeral sessions (omitting `statefulSessionId`) are deterministically deleted via
 *   `Control.DeleteActor` once execution finishes so temporary actors never leak.
 * - Durable sessions (`statefulSessionId`) remain warm for reuse across turns and can be
 *   explicitly suspended (`SuspendSession`) or deleted (`DeleteSession`), checking HTTP statuses.
 *
 * **Persistence baseline**:
 * - Day-1 portable disk/workspace persistence (`DISK`/`ROOTFS` + warm idle TTL) preserves
 *   `/workspace` files across suspend/resume; in-memory kernel variables survive while warm and
 *   reset on cold restart after disk-only suspend.
 * - Full RAM snapshot resume (`MEMORY`) for live in-memory kernel variables is an optional turbo
 *   fast-path when supported by the cluster.
 */
export class SubstrateCodeExecutionBackend {
    private readonly routerBaseUrl: string;
    private readonly ateApiBaseUrl: string;
    private readonly ateApiToken: string | undefined;
    private readonly atespace: string;
    private readonly actorTemplateAtespace: string;
    private readonly pythonTemplateName: string;
    private readonly nodeTemplateName: string | undefined;
    private readonly fetchImpl: typeof fetch;
    private readonly provisionedActors = new Set<string>();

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
        this.actorTemplateAtespace = options.actorTemplateAtespace ?? this.atespace;
        this.pythonTemplateName = options.pythonTemplateName ?? 'mj-python-datascience';
        this.nodeTemplateName = options.nodeTemplateName?.trim() || undefined;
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

    /** Executes code inside a Substrate kernel actor via `atenet-router` with cold-actor lifecycle. */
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

        if (params.language === 'javascript' && !this.nodeTemplateName) {
            return {
                success: false,
                error:
                    'Stateful JavaScript execution via Agent Substrate is not supported without a configured custom nodeTemplateName kernel workload. ' +
                    "Use stateless 'javascript' (local isolated-vm) or 'python' for stateful Substrate sessions.",
                errorType: 'RUNTIME_ERROR',
            };
        }

        const resolvedLimits = ResolveExecutionLimits({
            timeoutSeconds: params.timeoutSeconds,
            memoryLimitMB: params.memoryLimitMB,
        });
        const timeoutSeconds = resolvedLimits.TimeoutSeconds ?? 30;
        const isEphemeral = !params.statefulSessionId;
        const actorName = this.BuildActorName(params.language, params.statefulSessionId);
        const templateName = params.language === 'python' ? this.pythonTemplateName : this.nodeTemplateName!;

        const startMs = Date.now();
        let provisionedViaControlPlane = false;

        try {
            if (this.ateApiBaseUrl) {
                await this.ensureActorReady(actorName, templateName);
                provisionedViaControlPlane = true;
            }

            const result = await this.invokeKernel(
                actorName,
                templateName,
                params,
                timeoutSeconds,
                resolvedLimits.MemoryLimitMB ?? 128,
                startMs,
            );
            return result;
        } catch (error) {
            return {
                success: false,
                error: error instanceof Error ? error.message : String(error),
                errorType: 'RUNTIME_ERROR',
                executionTimeMs: Date.now() - startMs,
            };
        } finally {
            if (isEphemeral && provisionedViaControlPlane && this.ateApiBaseUrl) {
                try {
                    await this.deleteActorInternal(actorName);
                } catch (cleanupError) {
                    const detail = cleanupError instanceof Error ? cleanupError.message : String(cleanupError);
                    LogError(
                        `SubstrateCodeExecutionBackend: failed to clean up ephemeral actor ${this.atespace}/${actorName}: ${detail}`,
                    );
                }
            }
        }
    }

    /** Suspends a stateful code execution session's Substrate Actor, throwing on non-2xx responses. */
    public async SuspendSession(language: 'javascript' | 'python', sessionId: string): Promise<void> {
        if (!this.ateApiBaseUrl) {
            throw new Error('Cannot suspend Substrate code session: ateApiBaseUrl (SUBSTRATE_ATE_API_URL) is not configured.');
        }
        const actorName = this.BuildActorName(language, sessionId);
        await this.controlRpc('SuspendActor', {
            actor: { atespace: this.atespace, name: actorName },
        });
        this.provisionedActors.delete(actorName);
    }

    /** Permanently deletes a code execution session's Substrate Actor, throwing on non-2xx/non-404 responses. */
    public async DeleteSession(language: 'javascript' | 'python', sessionId: string): Promise<void> {
        if (!this.ateApiBaseUrl) {
            throw new Error('Cannot delete Substrate code session: ateApiBaseUrl (SUBSTRATE_ATE_API_URL) is not configured.');
        }
        const actorName = this.BuildActorName(language, sessionId);
        await this.deleteActorInternal(actorName);
    }

    /** Ensures the target actor exists (creating from template when cold) and is resumed. */
    private async ensureActorReady(actorName: string, templateName: string): Promise<void> {
        if (this.provisionedActors.has(actorName)) {
            return;
        }
        let createdInThisAttempt = false;
        try {
            const existing = await this.controlRpc(
                'GetActor',
                { actor: { atespace: this.atespace, name: actorName } },
                true,
            );
            if (!existing) {
                await this.controlRpc('CreateActor', {
                    actor: {
                        metadata: { atespace: this.atespace, name: actorName },
                        actorTemplate: {
                            atespace: this.actorTemplateAtespace,
                            name: templateName,
                        },
                    },
                });
                createdInThisAttempt = true;
            }
            await this.controlRpc('ResumeActor', {
                actor: { atespace: this.atespace, name: actorName },
            });
            this.provisionedActors.add(actorName);
        } catch (error) {
            if (createdInThisAttempt) {
                try {
                    await this.deleteActorInternal(actorName);
                } catch (cleanupErr) {
                    const detail = cleanupErr instanceof Error ? cleanupErr.message : String(cleanupErr);
                    LogError(
                        `SubstrateCodeExecutionBackend: compensating DeleteActor failed for ${this.atespace}/${actorName}: ${detail}`,
                    );
                }
            }
            throw error;
        }
    }

    private async invokeKernel(
        actorName: string,
        templateName: string,
        params: CodeExecutionParams,
        timeoutSeconds: number,
        memoryLimitMB: number,
        startMs: number,
    ): Promise<CodeExecutionResult> {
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
                    memoryLimitMB,
                }),
                signal: controller.signal,
            });

            if (response.status === 404 && !this.ateApiBaseUrl) {
                this.provisionedActors.delete(actorName);
                return {
                    success: false,
                    error:
                        `Substrate kernel actor ${this.atespace}/${actorName} not found (404) and ateApiBaseUrl ` +
                        '(SUBSTRATE_ATE_API_URL) is not configured to provision cold actors on demand.',
                    errorType: 'RUNTIME_ERROR',
                    executionTimeMs: Date.now() - startMs,
                };
            }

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

    private async deleteActorInternal(actorName: string): Promise<void> {
        await this.controlRpc(
            'DeleteActor',
            { actor: { atespace: this.atespace, name: actorName } },
            true,
        );
        this.provisionedActors.delete(actorName);
    }

    private async controlRpc(
        method: string,
        body: Record<string, unknown>,
        allowNotFound = false,
    ): Promise<Record<string, unknown> | null> {
        const response = await this.fetchImpl(`${this.ateApiBaseUrl}/substrate.ateapi.v1.Control/${method}`, {
            method: 'POST',
            headers: this.buildAteApiHeaders(),
            body: JSON.stringify(body),
        });
        if (allowNotFound && response.status === 404) {
            return null;
        }
        if (!response.ok) {
            const detail = await response.text().catch(() => '');
            throw new Error(
                `Substrate Control.${method} failed (${response.status} ${response.statusText}): ${detail}`,
            );
        }
        const text = await response.text();
        return text ? (JSON.parse(text) as Record<string, unknown>) : {};
    }

    private buildAteApiHeaders(): Record<string, string> {
        const headers: Record<string, string> = { 'Content-Type': 'application/json' };
        if (this.ateApiToken) {
            headers['Authorization'] = `Bearer ${this.ateApiToken}`;
        }
        return headers;
    }
}
