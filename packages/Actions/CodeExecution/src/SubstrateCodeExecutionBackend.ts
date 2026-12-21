import crypto from 'node:crypto';
import { LogError, LogStatus } from '@memberjunction/core';
import { CodeExecutionParams, CodeExecutionResult } from './types';
import { ResolveExecutionLimits } from './limits';

/** Max DNS-1123 actor name length per Kubernetes / Substrate naming constraints. */
const MAX_DNS_LABEL_LENGTH = 63;
/** Short SHA-256 hex digest suffix length for collision-resistant durable actor names. */
const HASH_SUFFIX_LENGTH = 8;
/** Default kernel execution timeout when neither request nor limits specify one. */
const DEFAULT_KERNEL_TIMEOUT_SECONDS = 30;
/** Default kernel memory limit in MB when neither request nor limits specify one. */
const DEFAULT_KERNEL_MEMORY_MB = 128;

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
    kernelReset?: boolean;
}

/** Result of coordinating actor readiness for a single invocation. */
interface ActorReadinessResult {
    /** True ONLY when this specific invocation created the actor via `Control.CreateActor`. */
    createdByThisInvocation: boolean;
}

/**
 * Stateful polyglot code execution backend backed by Agent Substrate Actors
 * (`mj-python-datascience` for Python; optional custom `nodeTemplateName` for stateful Node).
 *
 * Pure, stateless JavaScript stays on the `<10ms` local `isolated-vm` `WorkerPool`.
 *
 * **Lifecycle & isolation contract**:
 * - Ephemeral actors (`code-<lang>-eph-<uuid>`) and durable session actors
 *   (`code-<lang>-s-<slug>-<hash8>`) occupy strictly disjoint namespaces so an ephemeral request
 *   can never alias or delete a durable session actor.
 * - Blank `statefulSessionId` values (`""` / whitespace) are rejected explicitly rather than
 *   falling back to a default actor name.
 * - Ephemeral executions require `ateApiBaseUrl` so temporary actors are provisioned and deleted
 *   deterministically, and deletion runs ONLY when this invocation confirmed creation ownership.
 *   Router-only mode (`ateApiBaseUrl === ''`) is supported exclusively for pre-provisioned durable
 *   `statefulSessionId` actors managed externally.
 * - Cold actor acquisitions are coordinated per actor name so concurrent cold callers share one
 *   `GetActor -> CreateActor -> ResumeActor` flight rather than racing duplicate creations.
 * - Kernel HTTP 404 responses always invalidate the local readiness cache (even when `ateApiBaseUrl`
 *   is configured) and safely reprovision once before retrying.
 *
 * **Persistence baseline**:
 * - Day-1 portable disk/workspace persistence (`DISK`/`ROOTFS` + warm idle TTL) preserves
 *   `/workspace` files across suspend/resume; in-memory kernel variables survive while warm and
 *   reset on cold restart after disk-only suspend.
 * - `MEMORY` fidelity is a best-effort preference that the cluster may downgrade to disk-only
 *   fidelity per upstream `ateapi.proto` snapshot semantics.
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
    private readonly inFlightAcquisitions = new Map<string, Promise<ActorReadinessResult>>();
    private readonly pendingCleanups = new Set<string>();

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

    /** Returns actor names whose ephemeral cleanup failed and are pending reconciliation. */
    public GetPendingCleanups(): string[] {
        return Array.from(this.pendingCleanups);
    }

    /** Retries deletion for any actors whose ephemeral cleanup previously failed. */
    public async ReconcilePendingCleanups(): Promise<{ Reconciled: string[]; Remaining: string[] }> {
        const reconciled: string[] = [];
        for (const actorName of Array.from(this.pendingCleanups)) {
            if (!this.ateApiBaseUrl) {
                break;
            }
            try {
                await this.deleteActorInternal(actorName);
                this.pendingCleanups.delete(actorName);
                reconciled.push(actorName);
            } catch {
                // Keep in pendingCleanups for next reconciliation attempt.
            }
        }
        return { Reconciled: reconciled, Remaining: Array.from(this.pendingCleanups) };
    }

    /**
     * Builds a collision-resistant DNS-1123 actor name for a code execution session.
     *
     * Durable sessions (`sessionId` provided) use namespace `code-<lang>-s-<slug>-<hash8>` so
     * distinct IDs never alias across normalization/truncation.
     * Ephemeral sessions (`sessionId === undefined`) use disjoint namespace `code-<lang>-eph-<uuid>`
     * so ephemeral teardown can never target a durable session actor.
     */
    public BuildActorName(language: 'javascript' | 'python', sessionId?: string): string {
        const prefix = language === 'python' ? 'py' : 'js';
        if (sessionId === undefined) {
            const unique = crypto.randomUUID().replace(/-/g, '').slice(0, 16);
            return `code-${prefix}-eph-${unique}`;
        }

        const trimmed = sessionId.trim();
        if (trimmed.length === 0) {
            throw new Error(
                'statefulSessionId must be a non-empty string when provided (omit statefulSessionId for ephemeral execution).',
            );
        }

        const hash = crypto.createHash('sha256').update(trimmed).digest('hex').slice(0, HASH_SUFFIX_LENGTH);
        const namePrefix = `code-${prefix}-s-`;
        const maxSlugLen = MAX_DNS_LABEL_LENGTH - namePrefix.length - 1 - HASH_SUFFIX_LENGTH;
        const safeSlug = trimmed
            .toLowerCase()
            .replace(/[^a-z0-9-]/g, '-')
            .replace(/-+/g, '-')
            .replace(/^-+|-+$/g, '')
            .slice(0, maxSlugLen)
            .replace(/-+$/g, '');
        return `${namePrefix}${safeSlug || 's'}-${hash}`;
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

        if (params.abortSignal?.aborted) {
            return {
                success: false,
                error: 'Code execution was cancelled before dispatch',
                errorType: 'TIMEOUT',
                executionTimeMs: 0,
            };
        }

        // Reject explicitly supplied blank statefulSessionId so it can never fall back to a shared
        // or ephemeral actor name and risk deleting a durable session.
        if (params.statefulSessionId !== undefined && params.statefulSessionId.trim().length === 0) {
            return {
                success: false,
                error:
                    'statefulSessionId must be a non-empty string when provided ' +
                    '(omit statefulSessionId for ephemeral execution).',
                errorType: 'RUNTIME_ERROR',
                executionTimeMs: 0,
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

        // Determine ephemerality ONCE from the validated durableSessionId and use consistently.
        const durableSessionId =
            params.statefulSessionId !== undefined ? params.statefulSessionId.trim() : undefined;
        const isEphemeral = durableSessionId === undefined;

        if (isEphemeral && !this.ateApiBaseUrl) {
            return {
                success: false,
                error:
                    'Ephemeral Agent Substrate code execution requires ateApiBaseUrl (SUBSTRATE_ATE_API_URL) ' +
                    'for provision-and-cleanup lifecycle management. Configure ateApiBaseUrl or pass a ' +
                    'pre-provisioned statefulSessionId for router-only mode.',
                errorType: 'RUNTIME_ERROR',
                executionTimeMs: 0,
            };
        }

        const resolvedLimits = ResolveExecutionLimits({
            timeoutSeconds: params.timeoutSeconds,
            memoryLimitMB: params.memoryLimitMB,
        });
        const timeoutSeconds = resolvedLimits.TimeoutSeconds ?? DEFAULT_KERNEL_TIMEOUT_SECONDS;
        const memoryLimitMB = resolvedLimits.MemoryLimitMB ?? DEFAULT_KERNEL_MEMORY_MB;
        const actorName = this.BuildActorName(params.language, durableSessionId);
        const templateName = params.language === 'python' ? this.pythonTemplateName : this.nodeTemplateName!;

        const startMs = Date.now();
        let createdByThisInvocation = false;

        try {
            if (this.ateApiBaseUrl) {
                const readiness = await this.ensureActorReady(actorName, templateName);
                createdByThisInvocation = readiness.createdByThisInvocation;
            }

            const firstAttempt = await this.invokeKernel(
                actorName,
                templateName,
                params,
                timeoutSeconds,
                memoryLimitMB,
                startMs,
            );

            // If a cached durable actor disappeared remotely (router HTTP 404 before kernel execution),
            // invalidate cache, reprovision cleanly via control plane, and retry once.
            if (firstAttempt.actorNotFound && this.ateApiBaseUrl && !params.abortSignal?.aborted) {
                this.provisionedActors.delete(actorName);
                const reprovisioned = await this.ensureActorReady(actorName, templateName);
                createdByThisInvocation = createdByThisInvocation || reprovisioned.createdByThisInvocation;
                const retryAttempt = await this.invokeKernel(
                    actorName,
                    templateName,
                    params,
                    timeoutSeconds,
                    memoryLimitMB,
                    startMs,
                );
                return retryAttempt.result;
            }

            return firstAttempt.result;
        } catch (error) {
            return {
                success: false,
                error: error instanceof Error ? error.message : String(error),
                errorType: 'RUNTIME_ERROR',
                executionTimeMs: Date.now() - startMs,
            };
        } finally {
            // Delete an ephemeral actor ONLY when this invocation confirmed creation ownership.
            if (isEphemeral && createdByThisInvocation && this.ateApiBaseUrl) {
                try {
                    await this.deleteActorInternal(actorName);
                    this.pendingCleanups.delete(actorName);
                } catch (cleanupError) {
                    // Retain actor in provisionedActors and record pending cleanup until deletion succeeds.
                    this.pendingCleanups.add(actorName);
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
        this.pendingCleanups.delete(actorName);
    }

    /**
     * Ensures the target actor exists (creating from template when cold) and is resumed.
     * Coordinates concurrent cold callers targeting the same actor so only one acquisition runs
     * at a time; callers that join an in-flight acquisition never claim creation ownership.
     */
    private async ensureActorReady(actorName: string, templateName: string): Promise<ActorReadinessResult> {
        if (this.provisionedActors.has(actorName)) {
            return { createdByThisInvocation: false };
        }

        const existingFlight = this.inFlightAcquisitions.get(actorName);
        if (existingFlight) {
            await existingFlight;
            return { createdByThisInvocation: false };
        }

        const flight = this.provisionActorInternal(actorName, templateName);
        this.inFlightAcquisitions.set(actorName, flight);
        try {
            return await flight;
        } finally {
            if (this.inFlightAcquisitions.get(actorName) === flight) {
                this.inFlightAcquisitions.delete(actorName);
            }
        }
    }

    private async provisionActorInternal(actorName: string, templateName: string): Promise<ActorReadinessResult> {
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
            return { createdByThisInvocation: createdInThisAttempt };
        } catch (error) {
            if (createdInThisAttempt) {
                try {
                    await this.deleteActorInternal(actorName);
                } catch (cleanupErr) {
                    this.pendingCleanups.add(actorName);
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
    ): Promise<{ result: CodeExecutionResult; actorNotFound: boolean }> {
        const requestId = crypto.randomUUID();
        const controller = new AbortController();
        let cancelledRemotely = false;

        const notifyRemoteCancel = (): void => {
            if (cancelledRemotely) {
                return;
            }
            cancelledRemotely = true;
            void this.fetchImpl(`${this.routerBaseUrl}/v1/kernel/cancel`, {
                method: 'POST',
                headers: {
                    'Content-Type': 'application/json',
                    'ate-target-actor': `${this.atespace}/${actorName}`,
                },
                body: JSON.stringify({ requestId }),
            }).catch(() => {
                // Best-effort cancellation notification to the kernel supervisor.
            });
        };

        const timeoutHandle = setTimeout(() => {
            notifyRemoteCancel();
            controller.abort();
        }, timeoutSeconds * 1000);
        const onExternalAbort = (): void => {
            notifyRemoteCancel();
            controller.abort();
        };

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
                    requestId,
                    code: params.code,
                    language: params.language,
                    inputData: params.inputData,
                    timeoutSeconds,
                    memoryLimitMB,
                }),
                signal: controller.signal,
            });

            if (response.status === 404) {
                this.provisionedActors.delete(actorName);
                return {
                    actorNotFound: true,
                    result: {
                        success: false,
                        error: this.ateApiBaseUrl
                            ? `Substrate kernel actor ${this.atespace}/${actorName} not found (404).`
                            : `Substrate kernel actor ${this.atespace}/${actorName} not found (404) and ateApiBaseUrl ` +
                              '(SUBSTRATE_ATE_API_URL) is not configured to provision cold actors on demand.',
                        errorType: 'RUNTIME_ERROR',
                        executionTimeMs: Date.now() - startMs,
                    },
                };
            }

            if (!response.ok) {
                const detail = await response.text().catch(() => '');
                return {
                    actorNotFound: false,
                    result: {
                        success: false,
                        error: `Substrate kernel execution failed (${response.status} ${response.statusText}): ${detail}`,
                        errorType: 'RUNTIME_ERROR',
                        executionTimeMs: Date.now() - startMs,
                    },
                };
            }

            const payload = (await response.json()) as KernelExecuteResponse;
            LogStatus(
                `SubstrateCodeExecutionBackend: executed ${params.language} on ${this.atespace}/${actorName} ` +
                    `(success=${payload.success}, elapsed=${payload.executionTimeMs ?? Date.now() - startMs}ms)`,
            );
            const result: CodeExecutionResult = {
                success: payload.success,
                output: payload.output,
                logs: payload.logs ?? [],
                error: payload.error,
                errorType: payload.errorType,
                executionTimeMs: payload.executionTimeMs ?? Date.now() - startMs,
            };
            if (payload.kernelReset !== undefined) {
                result.kernelReset = payload.kernelReset;
            }
            return { actorNotFound: false, result };
        } catch (error) {
            const isAbort = controller.signal.aborted;
            return {
                actorNotFound: false,
                result: {
                    success: false,
                    error: isAbort
                        ? `Code execution timed out or was cancelled after ${timeoutSeconds}s`
                        : error instanceof Error
                          ? error.message
                          : String(error),
                    errorType: isAbort ? 'TIMEOUT' : 'RUNTIME_ERROR',
                    executionTimeMs: Date.now() - startMs,
                },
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
