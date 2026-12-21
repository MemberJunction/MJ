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
    /** Acquisition generation identifying this specific actor incarnation. */
    generation: number;
    /** Unique incarnation token for generation-fenced cleanup reconciliation. */
    incarnationId: string;
}

/** Generation-fenced record of an actor whose remote `DeleteActor` failed and awaits reconciliation. */
interface PendingActorCleanup {
    actorName: string;
    generation: number;
    incarnationId: string;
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
 * - Cold actor acquisitions and cleanup reconciliations are coordinated per actor and fenced by
 *   monotonic acquisition generation so stale compensation records are automatically retired when
 *   a session recovers and can NEVER delete a healthy or actively executing durable actor.
 * - A single absolute end-to-end deadline covers provisioning, reprovisioning, and kernel execution.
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
    private readonly actorGenerations = new Map<string, number>();
    private readonly activeExecutions = new Map<string, number>();
    private readonly inFlightAcquisitions = new Map<string, Promise<ActorReadinessResult>>();
    private readonly pendingCleanups = new Map<string, PendingActorCleanup>();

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

    /** Returns actor names whose failed cleanup is still pending reconciliation. */
    public GetPendingCleanups(): string[] {
        return Array.from(this.pendingCleanups.keys());
    }

    /**
     * Retries deletion for pending failed cleanups whose actor incarnation has NOT been
     * recovered/reacquired and is NOT currently acquiring or executing. Stale compensation records
     * for recovered actors are retired without calling `DeleteActor`.
     */
    public async ReconcilePendingCleanups(): Promise<{ Reconciled: string[]; Remaining: string[] }> {
        const reconciled: string[] = [];
        for (const [actorName, entry] of Array.from(this.pendingCleanups.entries())) {
            if (!this.ateApiBaseUrl) {
                break;
            }
            const currentGen = this.actorGenerations.get(actorName) ?? 0;
            if (currentGen > entry.generation) {
                // Actor recovered under a newer generation — retire obsolete cleanup record.
                this.pendingCleanups.delete(actorName);
                continue;
            }
            if (this.inFlightAcquisitions.has(actorName) || (this.activeExecutions.get(actorName) ?? 0) > 0) {
                // Actor is currently being acquired or executed — never delete live work.
                continue;
            }

            // Serialize reconciliation against concurrent acquisitions via a generation-checked flight.
            const reconFlight = (async (): Promise<ActorReadinessResult> => {
                // Re-verify generation inside the serialized slot before deleting.
                const latestGen = this.actorGenerations.get(actorName) ?? 0;
                if (latestGen > entry.generation) {
                    this.pendingCleanups.delete(actorName);
                    return { createdByThisInvocation: false, generation: latestGen, incarnationId: entry.incarnationId };
                }
                await this.deleteActorInternal(actorName);
                this.pendingCleanups.delete(actorName);
                reconciled.push(actorName);
                return { createdByThisInvocation: false, generation: latestGen, incarnationId: entry.incarnationId };
            })();

            this.inFlightAcquisitions.set(actorName, reconFlight);
            try {
                await reconFlight;
            } catch {
                // Keep recorded for next reconciliation attempt.
            } finally {
                if (this.inFlightAcquisitions.get(actorName) === reconFlight) {
                    this.inFlightAcquisitions.delete(actorName);
                }
            }
        }
        return { Reconciled: reconciled, Remaining: Array.from(this.pendingCleanups.keys()) };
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

    /** Executes code inside a Substrate kernel actor via `atenet-router` under one end-to-end deadline. */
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

        // Single absolute end-to-end deadline shared across provisioning, reprovisioning, and kernel execution.
        const startMs = Date.now();
        const deadlineMs = startMs + timeoutSeconds * 1000;
        const invocationController = new AbortController();
        const deadlineTimer = setTimeout(() => invocationController.abort(), timeoutSeconds * 1000);
        const onExternalAbort = (): void => invocationController.abort();
        if (params.abortSignal) {
            params.abortSignal.addEventListener('abort', onExternalAbort, { once: true });
        }

        let createdByThisInvocation = false;
        let readinessGeneration = this.actorGenerations.get(actorName) ?? 0;
        let readinessIncarnationId: string = crypto.randomUUID();
        this.activeExecutions.set(actorName, (this.activeExecutions.get(actorName) ?? 0) + 1);

        try {
            if (this.ateApiBaseUrl) {
                const readiness = await this.ensureActorReady(actorName, templateName, invocationController.signal);
                createdByThisInvocation = readiness.createdByThisInvocation;
                readinessGeneration = readiness.generation;
                readinessIncarnationId = readiness.incarnationId;
            }

            if (invocationController.signal.aborted || Date.now() >= deadlineMs) {
                return {
                    success: false,
                    error: `Code execution timed out or was cancelled after ${timeoutSeconds}s`,
                    errorType: 'TIMEOUT',
                    executionTimeMs: Date.now() - startMs,
                };
            }

            const firstAttempt = await this.invokeKernel(
                actorName,
                templateName,
                params,
                deadlineMs,
                timeoutSeconds,
                memoryLimitMB,
                startMs,
                invocationController.signal,
            );

            // If a cached durable actor disappeared remotely (router HTTP 404 before kernel execution),
            // invalidate cache, reprovision cleanly within the remaining deadline, and retry once.
            if (
                firstAttempt.actorNotFound &&
                this.ateApiBaseUrl &&
                !invocationController.signal.aborted &&
                Date.now() < deadlineMs
            ) {
                this.provisionedActors.delete(actorName);
                const reprovisioned = await this.ensureActorReady(actorName, templateName, invocationController.signal);
                createdByThisInvocation = createdByThisInvocation || reprovisioned.createdByThisInvocation;
                readinessGeneration = reprovisioned.generation;
                readinessIncarnationId = reprovisioned.incarnationId;
                const retryAttempt = await this.invokeKernel(
                    actorName,
                    templateName,
                    params,
                    deadlineMs,
                    timeoutSeconds,
                    memoryLimitMB,
                    startMs,
                    invocationController.signal,
                );
                return retryAttempt.result;
            }

            return firstAttempt.result;
        } catch (error) {
            const isAbort = invocationController.signal.aborted;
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
            clearTimeout(deadlineTimer);
            if (params.abortSignal) {
                params.abortSignal.removeEventListener('abort', onExternalAbort);
            }
            const remainingActive = Math.max(0, (this.activeExecutions.get(actorName) ?? 1) - 1);
            if (remainingActive === 0) {
                this.activeExecutions.delete(actorName);
            } else {
                this.activeExecutions.set(actorName, remainingActive);
            }

            // Delete an ephemeral actor ONLY when this invocation confirmed creation ownership.
            if (isEphemeral && createdByThisInvocation && this.ateApiBaseUrl) {
                try {
                    await this.deleteActorInternal(actorName);
                    this.pendingCleanups.delete(actorName);
                } catch (cleanupError) {
                    this.provisionedActors.delete(actorName);
                    this.pendingCleanups.set(actorName, {
                        actorName,
                        generation: readinessGeneration,
                        incarnationId: readinessIncarnationId,
                    });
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
    private async ensureActorReady(
        actorName: string,
        templateName: string,
        signal?: AbortSignal,
    ): Promise<ActorReadinessResult> {
        if (this.provisionedActors.has(actorName)) {
            return {
                createdByThisInvocation: false,
                generation: this.actorGenerations.get(actorName) ?? 0,
                incarnationId: crypto.randomUUID(),
            };
        }

        const existingFlight = this.inFlightAcquisitions.get(actorName);
        if (existingFlight) {
            const joined = await existingFlight;
            return {
                createdByThisInvocation: false,
                generation: joined.generation,
                incarnationId: joined.incarnationId,
            };
        }

        const flight = this.provisionActorInternal(actorName, templateName, signal);
        this.inFlightAcquisitions.set(actorName, flight);
        try {
            return await flight;
        } finally {
            if (this.inFlightAcquisitions.get(actorName) === flight) {
                this.inFlightAcquisitions.delete(actorName);
            }
        }
    }

    private async provisionActorInternal(
        actorName: string,
        templateName: string,
        signal?: AbortSignal,
    ): Promise<ActorReadinessResult> {
        const generation = (this.actorGenerations.get(actorName) ?? 0) + 1;
        this.actorGenerations.set(actorName, generation);
        const incarnationId = crypto.randomUUID();
        let createdInThisAttempt = false;
        try {
            const existing = await this.controlRpc(
                'GetActor',
                { actor: { atespace: this.atespace, name: actorName } },
                true,
                signal,
            );
            if (!existing) {
                await this.controlRpc(
                    'CreateActor',
                    {
                        actor: {
                            metadata: { atespace: this.atespace, name: actorName },
                            actorTemplate: {
                                atespace: this.actorTemplateAtespace,
                                name: templateName,
                            },
                        },
                    },
                    false,
                    signal,
                );
                createdInThisAttempt = true;
            }
            await this.controlRpc(
                'ResumeActor',
                {
                    actor: { atespace: this.atespace, name: actorName },
                },
                false,
                signal,
            );
            // Retire any stale failed-compensation record from an earlier incarnation now that the actor is healthy.
            this.pendingCleanups.delete(actorName);
            this.provisionedActors.add(actorName);
            return { createdByThisInvocation: createdInThisAttempt, generation, incarnationId };
        } catch (error) {
            if (createdInThisAttempt) {
                try {
                    await this.deleteActorInternal(actorName);
                } catch (cleanupErr) {
                    this.pendingCleanups.set(actorName, {
                        actorName,
                        generation,
                        incarnationId,
                    });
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
        deadlineMs: number,
        totalTimeoutSeconds: number,
        memoryLimitMB: number,
        startMs: number,
        signal: AbortSignal,
    ): Promise<{ result: CodeExecutionResult; actorNotFound: boolean }> {
        const remainingMs = deadlineMs - Date.now();
        if (signal.aborted || remainingMs <= 0) {
            return {
                actorNotFound: false,
                result: {
                    success: false,
                    error: `Code execution timed out or was cancelled after ${totalTimeoutSeconds}s`,
                    errorType: 'TIMEOUT',
                    executionTimeMs: Date.now() - startMs,
                },
            };
        }

        const requestId = crypto.randomUUID();
        const remainingTimeoutSeconds = Math.max(0.05, remainingMs / 1000);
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

        signal.addEventListener('abort', notifyRemoteCancel, { once: true });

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
                    timeoutSeconds: remainingTimeoutSeconds,
                    memoryLimitMB,
                }),
                signal,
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
            const isAbort = signal.aborted;
            return {
                actorNotFound: false,
                result: {
                    success: false,
                    error: isAbort
                        ? `Code execution timed out or was cancelled after ${totalTimeoutSeconds}s`
                        : error instanceof Error
                          ? error.message
                          : String(error),
                    errorType: isAbort ? 'TIMEOUT' : 'RUNTIME_ERROR',
                    executionTimeMs: Date.now() - startMs,
                },
            };
        } finally {
            signal.removeEventListener('abort', notifyRemoteCancel);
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
        signal?: AbortSignal,
    ): Promise<Record<string, unknown> | null> {
        const response = await this.fetchImpl(`${this.ateApiBaseUrl}/substrate.ateapi.v1.Control/${method}`, {
            method: 'POST',
            headers: this.buildAteApiHeaders(),
            body: JSON.stringify(body),
            ...(signal ? { signal } : {}),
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
