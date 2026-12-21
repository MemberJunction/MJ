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
    /** Timeout in ms for background/ephemeral DeleteActor cleanup RPCs (defaults to 5000ms). */
    cleanupTimeoutMs?: number;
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
    /** Authoritative control-plane actor UID when returned by `ate-api-server`. */
    actorUid?: string;
    /** Authoritative control-plane actor version when returned by `ate-api-server`. */
    actorVersion?: number | string;
}

/** Active shared acquisition flight with independent per-waiter abort/deadline ref-counting. */
interface InFlightAcquisition {
    promise: Promise<ActorReadinessResult>;
    controller: AbortController;
    activeWaiters: number;
}

/** Generation-fenced record of an actor whose remote `DeleteActor` failed and awaits reconciliation. */
interface PendingActorCleanup {
    actorName: string;
    generation: number;
    incarnationId: string;
    isDurable: boolean;
    actorUid?: string;
    actorVersion?: number | string;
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
    private readonly cleanupTimeoutMs: number;
    private readonly provisionedActors = new Set<string>();
    private readonly actorGenerations = new Map<string, number>();
    private readonly confirmedRecoveryGenerations = new Map<string, number>();
    private readonly activeExecutions = new Map<string, number>();
    private readonly inFlightAcquisitions = new Map<string, InFlightAcquisition>();
    private readonly inFlightCleanups = new Map<string, Promise<void>>();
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
        this.cleanupTimeoutMs = options.cleanupTimeoutMs ?? 5000;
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
            const confirmedGen = this.confirmedRecoveryGenerations.get(actorName) ?? 0;
            if (confirmedGen > entry.generation) {
                // Actor was confirmed recovered under a newer generation — retire obsolete cleanup record.
                this.pendingCleanups.delete(actorName);
                continue;
            }
            if (
                this.inFlightAcquisitions.has(actorName) ||
                this.inFlightCleanups.has(actorName) ||
                (this.activeExecutions.get(actorName) ?? 0) > 0
            ) {
                // Actor is currently being acquired, cleaned up, or executed — never race live work.
                continue;
            }

            // Track cleanup in `inFlightCleanups` (strictly distinct from `inFlightAcquisitions` so
            // callers waiting on cleanup always recheck readiness and reprovision after deletion).
            const cleanupFlight = (async (): Promise<void> => {
                const latestConfirmed = this.confirmedRecoveryGenerations.get(actorName) ?? 0;
                if (latestConfirmed > entry.generation) {
                    this.pendingCleanups.delete(actorName);
                    return;
                }
                if (entry.actorUid === undefined) {
                    // Without an authoritative creation UID we cannot prove ownership; never blindly delete.
                    this.pendingCleanups.delete(actorName);
                    return;
                }
                const getController = new AbortController();
                const getTimer = setTimeout(() => getController.abort(), this.cleanupTimeoutMs);
                let remote: Record<string, unknown> | null;
                try {
                    remote = await raceWithAbort(
                        this.controlRpc(
                            'GetActor',
                            { actor: { atespace: this.atespace, name: actorName } },
                            true,
                            getController.signal,
                        ),
                        getController.signal,
                    );
                } finally {
                    clearTimeout(getTimer);
                }
                if (!remote) {
                    this.provisionedActors.delete(actorName);
                    this.pendingCleanups.delete(actorName);
                    reconciled.push(actorName);
                    return;
                }
                const remoteMeta = extractActorMetadata(remote);
                if (remoteMeta.uid !== entry.actorUid) {
                    // Remote actor replaced by a different incarnation under the same name.
                    this.pendingCleanups.delete(actorName);
                    return;
                }
                if (
                    entry.actorVersion !== undefined &&
                    remoteMeta.version !== undefined &&
                    normalizeVersion(remoteMeta.version) !== normalizeVersion(entry.actorVersion)
                ) {
                    // Remote actor was mutated/recovered by another backend instance.
                    this.pendingCleanups.delete(actorName);
                    return;
                }
                const hasAuthoritativeMatch =
                    entry.actorUid !== undefined &&
                    normalizeVersion(entry.actorVersion) !== undefined &&
                    remoteMeta.uid === entry.actorUid &&
                    normalizeVersion(remoteMeta.version) === normalizeVersion(entry.actorVersion);
                if (!hasAuthoritativeMatch) {
                    // Without authoritative UID+version confirmation that this is still our untouched
                    // failed incarnation, never blindly delete a running or durable session actor
                    // (another backend instance may have already recovered it).
                    if (remoteMeta.isRunning || entry.isDurable) {
                        this.pendingCleanups.delete(actorName);
                        return;
                    }
                }
                await this.deleteActorInternal(actorName, {
                    uid: entry.actorUid,
                    version: entry.actorVersion,
                });
                this.pendingCleanups.delete(actorName);
                reconciled.push(actorName);
            })();

            this.inFlightCleanups.set(actorName, cleanupFlight);
            try {
                await cleanupFlight;
            } catch (error) {
                const detail = error instanceof Error ? error.message : String(error);
                if (isPreconditionMismatchError(detail)) {
                    this.pendingCleanups.delete(actorName);
                }
                // Otherwise keep recorded for next reconciliation attempt.
            } finally {
                if (this.inFlightCleanups.get(actorName) === cleanupFlight) {
                    this.inFlightCleanups.delete(actorName);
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
        let readinessActorUid: string | undefined;
        let readinessActorVersion: number | string | undefined;
        this.activeExecutions.set(actorName, (this.activeExecutions.get(actorName) ?? 0) + 1);

        try {
            if (this.ateApiBaseUrl) {
                const readiness = await this.ensureActorReady(
                    actorName,
                    templateName,
                    !isEphemeral,
                    invocationController.signal,
                );
                createdByThisInvocation = readiness.createdByThisInvocation;
                readinessGeneration = readiness.generation;
                readinessIncarnationId = readiness.incarnationId;
                readinessActorUid = readiness.actorUid;
                readinessActorVersion = readiness.actorVersion;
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
                const reprovisioned = await this.ensureActorReady(
                    actorName,
                    templateName,
                    !isEphemeral,
                    invocationController.signal,
                );
                // Recompute creation ownership independently for the reprovisioned incarnation;
                // preserve ownership when GetActor returned the SAME immutable creation UID, but
                // never carry creation ownership onto a different/replacement actor UID.
                const sameCreatedIncarnation =
                    createdByThisInvocation &&
                    readinessActorUid !== undefined &&
                    reprovisioned.actorUid === readinessActorUid;
                createdByThisInvocation = reprovisioned.createdByThisInvocation || sameCreatedIncarnation;
                readinessGeneration = reprovisioned.generation;
                readinessIncarnationId = reprovisioned.incarnationId;
                readinessActorUid = reprovisioned.actorUid;
                readinessActorVersion = reprovisioned.actorVersion;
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
            try {
                const remainingActive = Math.max(0, (this.activeExecutions.get(actorName) ?? 1) - 1);
                if (remainingActive === 0) {
                    this.activeExecutions.delete(actorName);
                } else {
                    this.activeExecutions.set(actorName, remainingActive);
                }

                // Delete an ephemeral actor ONLY when this invocation confirmed creation ownership.
                // Keep deadlineTimer and external abort listener ACTIVE during the bounded cleanup wait
                // so a stalled DeleteActor can never hold a completed execution past its deadline/cancellation.
                if (isEphemeral && createdByThisInvocation && readinessActorUid !== undefined && this.ateApiBaseUrl) {
                    const cleanupPromise = this.runTrackedCleanup(
                        actorName,
                        {
                            actorName,
                            generation: readinessGeneration,
                            incarnationId: readinessIncarnationId,
                            isDurable: false,
                            actorUid: readinessActorUid,
                            actorVersion: readinessActorVersion,
                        },
                        'failed to clean up ephemeral actor',
                    );
                    if (!invocationController.signal.aborted && Date.now() < deadlineMs) {
                        await raceWithAbort(cleanupPromise, invocationController.signal).catch(() => {
                            // Bounded by caller deadline/abort; background cleanup remains tracked in pendingCleanups.
                        });
                    }
                }
            } finally {
                clearTimeout(deadlineTimer);
                if (params.abortSignal) {
                    params.abortSignal.removeEventListener('abort', onExternalAbort);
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
        isDurable: boolean,
        signal?: AbortSignal,
    ): Promise<ActorReadinessResult> {
        while (true) {
            if (signal?.aborted) {
                throw new Error(`Substrate actor acquisition aborted for ${this.atespace}/${actorName}`);
            }

            // Wait for any in-flight cleanup/reconciliation first, then loop to recheck readiness
            // so a completed deletion NEVER masquerades as a ready actor.
            const activeCleanup = this.inFlightCleanups.get(actorName);
            if (activeCleanup) {
                await raceWithAbort(
                    activeCleanup.catch(() => undefined),
                    signal,
                );
                continue;
            }

            if (this.provisionedActors.has(actorName)) {
                return {
                    createdByThisInvocation: false,
                    generation: this.actorGenerations.get(actorName) ?? 0,
                    incarnationId: crypto.randomUUID(),
                };
            }

            const existingFlight = this.inFlightAcquisitions.get(actorName);
            if (existingFlight) {
                const joined = await this.awaitFlightWithCallerSignal(existingFlight, signal);
                if (!this.provisionedActors.has(actorName)) {
                    continue;
                }
                return {
                    createdByThisInvocation: false,
                    generation: joined.generation,
                    incarnationId: joined.incarnationId,
                    actorUid: joined.actorUid,
                    actorVersion: joined.actorVersion,
                };
            }

            const flightController = new AbortController();
            const flight: InFlightAcquisition = {
                promise: Promise.resolve({
                    createdByThisInvocation: false,
                    generation: 0,
                    incarnationId: '',
                }),
                controller: flightController,
                activeWaiters: 0,
            };
            flight.promise = this.provisionActorInternal(
                actorName,
                templateName,
                isDurable,
                flightController.signal,
            ).finally(() => {
                if (this.inFlightAcquisitions.get(actorName) === flight) {
                    this.inFlightAcquisitions.delete(actorName);
                }
            });
            // Prevent unhandled rejection when all waiters abort before the underlying flight settles.
            flight.promise.catch(() => undefined);
            this.inFlightAcquisitions.set(actorName, flight);
            return await this.awaitFlightWithCallerSignal(flight, signal);
        }
    }

    /**
     * Awaits a shared acquisition flight bounded independently by this caller's `signal`.
     * Aborting a single caller immediately rejects that caller without tearing down the shared
     * flight unless it was the last active waiter.
     */
    private async awaitFlightWithCallerSignal(
        flight: InFlightAcquisition,
        signal?: AbortSignal,
    ): Promise<ActorReadinessResult> {
        if (signal?.aborted) {
            throw new Error('Substrate actor acquisition cancelled before wait');
        }
        flight.activeWaiters += 1;
        let decremented = false;
        const releaseWaiter = (shouldAbortIfLast: boolean): void => {
            if (decremented) {
                return;
            }
            decremented = true;
            flight.activeWaiters = Math.max(0, flight.activeWaiters - 1);
            if (shouldAbortIfLast && flight.activeWaiters === 0) {
                flight.controller.abort();
            }
        };
        const onAbort = (): void => releaseWaiter(true);
        signal?.addEventListener('abort', onAbort, { once: true });
        try {
            return await raceWithAbort(flight.promise, signal);
        } finally {
            signal?.removeEventListener('abort', onAbort);
            releaseWaiter(false);
        }
    }

    private async provisionActorInternal(
        actorName: string,
        templateName: string,
        isDurable: boolean,
        signal?: AbortSignal,
    ): Promise<ActorReadinessResult> {
        const generation = (this.actorGenerations.get(actorName) ?? 0) + 1;
        this.actorGenerations.set(actorName, generation);
        const incarnationId = crypto.randomUUID();
        let createdInThisAttempt = false;
        let createdUid: string | undefined;
        let createdVersion: number | string | undefined;
        let actorUid: string | undefined;
        let actorVersion: number | string | undefined;
        try {
            const existing = await this.controlRpc(
                'GetActor',
                { actor: { atespace: this.atespace, name: actorName } },
                true,
                signal,
            );
            if (!existing) {
                const created = await this.controlRpc(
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
                const createdMeta = extractActorMetadata(created);
                createdUid = createdMeta.uid;
                createdVersion = createdMeta.version;
                actorUid = createdUid;
                actorVersion = createdVersion;
            } else {
                const existingMeta = extractActorMetadata(existing);
                actorUid = existingMeta.uid;
                actorVersion = existingMeta.version;
            }
            const resumeOptions: Record<string, unknown> = {};
            if (actorUid !== undefined) {
                resumeOptions.uid = actorUid;
            }
            if (actorVersion !== undefined) {
                const normVer = normalizeVersion(actorVersion);
                if (normVer !== undefined) {
                    resumeOptions.version = typeof actorVersion === 'number' ? actorVersion : normVer;
                }
            }
            const resumed = await this.controlRpc(
                'ResumeActor',
                {
                    actor: { atespace: this.atespace, name: actorName },
                    ...(Object.keys(resumeOptions).length > 0 ? { options: resumeOptions } : {}),
                },
                false,
                signal,
            );
            const resumedMeta = extractActorMetadata(resumed);
            if (actorUid !== undefined && resumedMeta.uid !== undefined && resumedMeta.uid !== actorUid) {
                throw new Error(
                    `Substrate code actor ${this.atespace}/${actorName} UID changed from '${actorUid}' to '${resumedMeta.uid}' during ResumeActor; refusing to adopt replacement actor.`,
                );
            }
            // Never adopt a ResumeActor UID as creation ownership when CreateActor omitted metadata.uid.
            if (!createdInThisAttempt) {
                actorUid = actorUid ?? resumedMeta.uid;
            }
            actorVersion = resumedMeta.version ?? actorVersion;

            // Retire any stale failed-compensation record from an earlier incarnation now that the actor is healthy.
            this.pendingCleanups.delete(actorName);
            this.provisionedActors.add(actorName);
            const prevConfirmed = this.confirmedRecoveryGenerations.get(actorName) ?? 0;
            if (generation > prevConfirmed) {
                this.confirmedRecoveryGenerations.set(actorName, generation);
            }
            const hasVerifiedCreationOwnership = createdInThisAttempt && createdUid !== undefined;
            return {
                createdByThisInvocation: hasVerifiedCreationOwnership,
                generation,
                incarnationId,
                actorUid: createdInThisAttempt ? createdUid : actorUid,
                actorVersion,
            };
        } catch (error) {
            if (createdInThisAttempt && createdUid !== undefined) {
                // Target ONLY the immutable createdUid (never adopt a replacement or unidentified actor).
                const cleanupPromise = this.runTrackedCleanup(
                    actorName,
                    {
                        actorName,
                        generation,
                        incarnationId,
                        isDurable,
                        actorUid: createdUid,
                        actorVersion: actorVersion ?? createdVersion,
                    },
                    'compensating DeleteActor failed for',
                );
                // If the caller is not yet aborted, await compensating delete bounded by signal;
                // if already cancelled/timed out, return immediately while tracked cleanup settles asynchronously.
                if (!signal?.aborted) {
                    await raceWithAbort(cleanupPromise, signal).catch(() => {
                        // Signal expired while cleanup was stalled; tracked in pendingCleanups for reconciliation.
                    });
                }
            } else if (createdInThisAttempt) {
                this.provisionedActors.delete(actorName);
                LogError(
                    `SubstrateCodeExecutionBackend: skipping compensating DeleteActor for ${this.atespace}/${actorName} because CreateActor omitted authoritative metadata.uid`,
                );
            }
            throw error;
        }
    }

    /**
     * Records a pending cleanup BEFORE issuing `DeleteActor` and tracks the in-flight cleanup in
     * `inFlightCleanups` (separate from `inFlightAcquisitions`) so stalled deletions never block
     * cancelled callers and never masquerade as actor readiness.
     */
    private runTrackedCleanup(
        actorName: string,
        entry: PendingActorCleanup,
        errorLabel: string,
    ): Promise<void> {
        this.provisionedActors.delete(actorName);
        this.pendingCleanups.set(actorName, entry);
        const cleanupPromise = (async (): Promise<void> => {
            try {
                await this.deleteActorInternal(actorName, {
                    uid: entry.actorUid,
                    version: entry.actorVersion,
                });
                const currentPending = this.pendingCleanups.get(actorName);
                if (currentPending?.incarnationId === entry.incarnationId) {
                    this.pendingCleanups.delete(actorName);
                }
            } catch (cleanupErr) {
                const detail = cleanupErr instanceof Error ? cleanupErr.message : String(cleanupErr);
                if (isPreconditionMismatchError(detail)) {
                    const currentPending = this.pendingCleanups.get(actorName);
                    if (currentPending?.incarnationId === entry.incarnationId) {
                        this.pendingCleanups.delete(actorName);
                    }
                } else {
                    LogError(
                        `SubstrateCodeExecutionBackend: ${errorLabel} ${this.atespace}/${actorName}: ${detail}`,
                    );
                }
            }
        })();
        const tracked = cleanupPromise.finally(() => {
            if (this.inFlightCleanups.get(actorName) === tracked) {
                this.inFlightCleanups.delete(actorName);
            }
        });
        this.inFlightCleanups.set(actorName, tracked);
        return tracked;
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

    private async deleteActorInternal(
        actorName: string,
        options?: { uid?: string; version?: number | string },
    ): Promise<void> {
        const deleteOptions: Record<string, unknown> = {};
        if (options?.uid !== undefined) {
            deleteOptions.uid = options.uid;
        }
        if (options?.version !== undefined) {
            const norm = normalizeVersion(options.version);
            if (norm !== undefined) {
                deleteOptions.version = typeof options.version === 'number' ? options.version : norm;
            }
        }
        const cleanupController = new AbortController();
        const cleanupTimer = setTimeout(() => cleanupController.abort(), this.cleanupTimeoutMs);
        try {
            await raceWithAbort(
                this.controlRpc(
                    'DeleteActor',
                    {
                        actor: { atespace: this.atespace, name: actorName },
                        ...(Object.keys(deleteOptions).length > 0 ? { options: deleteOptions } : {}),
                    },
                    true,
                    cleanupController.signal,
                ),
                cleanupController.signal,
            );
            this.provisionedActors.delete(actorName);
        } finally {
            clearTimeout(cleanupTimer);
        }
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


function normalizeVersion(raw: unknown): string | undefined {
    if (typeof raw === 'number') {
        return Number.isFinite(raw) && Number.isInteger(raw) ? String(raw) : undefined;
    }
    if (typeof raw === 'string') {
        const trimmed = raw.trim();
        return /^-?\d+$/.test(trimmed) ? trimmed : undefined;
    }
    return undefined;
}

function extractActorMetadata(raw: Record<string, unknown> | null): {
    uid?: string;
    version?: number | string;
    isRunning: boolean;
} {
    if (!raw || typeof raw !== 'object') {
        return { isRunning: false };
    }
    const actor =
        raw.actor && typeof raw.actor === 'object' ? (raw.actor as Record<string, unknown>) : raw;
    const meta =
        actor.metadata && typeof actor.metadata === 'object'
            ? (actor.metadata as Record<string, unknown>)
            : undefined;
    const status =
        actor.status && typeof actor.status === 'object'
            ? (actor.status as Record<string, unknown>)
            : undefined;
    const state = typeof status?.state === 'string'
        ? status.state
        : typeof actor.state === 'string'
          ? actor.state
          : undefined;
    const uid = typeof meta?.uid === 'string' && meta.uid.trim().length > 0 ? meta.uid : undefined;
    const version =
        typeof meta?.version === 'number' && Number.isFinite(meta.version) && Number.isInteger(meta.version)
            ? meta.version
            : typeof meta?.version === 'string' && /^-?\d+$/.test(meta.version.trim())
              ? meta.version.trim()
              : undefined;
    const isRunning =
        state === 'ACTOR_STATE_RUNNING' ||
        state === 'RUNNING' ||
        state === 'ACTOR_STATE_RESUMING';
    return { uid, version, isRunning };
}

function isPreconditionMismatchError(detail: string): boolean {
    return /(?:\b409\b|\b412\b|FAILED_PRECONDITION|precondition|uid mismatch|version mismatch)/i.test(detail);
}

function raceWithAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
    if (!signal) {
        return promise;
    }
    if (signal.aborted) {
        return Promise.reject(new Error('Operation aborted'));
    }
    return new Promise<T>((resolve, reject) => {
        const onAbort = (): void => {
            reject(new Error('Operation aborted'));
        };
        signal.addEventListener('abort', onAbort, { once: true });
        promise.then(
            (val) => {
                signal.removeEventListener('abort', onAbort);
                resolve(val);
            },
            (err) => {
                signal.removeEventListener('abort', onAbort);
                reject(err);
            },
        );
    });
}
