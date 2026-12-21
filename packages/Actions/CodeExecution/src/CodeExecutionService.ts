/**
 * Code Execution Service
 *
 * Provides secure, sandboxed execution of JavaScript code using isolated-vm
 * running in separate worker processes for fault isolation.
 *
 * This service enables AI agents and workflows to generate and run code safely
 * without compromising system security or stability.
 *
 * Security Model (Multi-Layer Defense):
 * 1. Process Isolation - Workers run in separate processes (protects against V8 crashes)
 * 2. V8 Isolates - Code runs in isolated V8 contexts (protects against sandbox escapes)
 * 3. Module Blocking - Dangerous Node.js modules are blocked (fs, http, child_process, etc.)
 * 4. Resource Limits - Enforced timeout and memory limits (prevents DoS)
 * 5. Library Allowlist - Only pre-vetted libraries available (prevents supply chain attacks)
 *
 * @module @memberjunction/code-execution
 */

import { LogStatus } from '@memberjunction/core';
import { CodeExecutionParams, CodeExecutionResult } from './types';
import { WorkerPool, WorkerPoolOptions } from './WorkerPool';
import { ResolveExecutionLimits } from './limits';
import {
    SubstrateCodeExecutionBackend,
    SubstrateCodeExecutionOptions,
} from './SubstrateCodeExecutionBackend';

export interface CodeExecutionServiceOptions extends WorkerPoolOptions {
    /** Optional Agent Substrate backend configuration for Python and stateful sessions. */
    substrate?: SubstrateCodeExecutionOptions;
}

/**
 * Service for executing JavaScript code in a secure sandbox
 *
 * This service manages a pool of worker processes that execute code with full isolation.
 * If a worker crashes due to catastrophic errors, it's automatically restarted without
 * affecting the main application or other workers.
 */
export class CodeExecutionService {
    private workerPool: WorkerPool;
    private substrateBackend: SubstrateCodeExecutionBackend;
    private initialized: boolean = false;
    /**
     * Create a new CodeExecutionService
     *
     * @param options - Worker pool and optional Substrate backend configuration options
     */
    constructor(options: CodeExecutionServiceOptions = {}) {
        const { substrate, ...poolOptions } = options;
        this.workerPool = new WorkerPool(poolOptions);
        this.substrateBackend = new SubstrateCodeExecutionBackend(substrate);
    }

    /**
     * Initialize the service and worker pool
     *
     * This must be called before executing any code. It starts the worker processes
     * and waits for them to be ready.
     */
    async Initialize(): Promise<void> {
        if (!this.initialized) {
            await this.workerPool.initialize();
            this.initialized = true;
        }
    }

    /** @deprecated Use {@link Initialize}. */
    async initialize(): Promise<void> {
        return this.Initialize();
    }

    /**
     * Execute JavaScript code in a sandboxed environment
     *
     * The code runs in a worker process with full isolation. If the worker crashes
     * due to catastrophic errors, it will be automatically restarted without affecting
     * this call or the main application.
     *
     * @param params - Execution parameters (code, language, input data, limits)
     * @returns Execution result with output, logs, or error
     */
    async Execute(params: CodeExecutionParams): Promise<CodeExecutionResult> {
        // Validate parameters
        if (!params.code || typeof params.code !== 'string') {
            return {
                success: false,
                error: 'Code parameter is required and must be a string',
                errorType: 'RUNTIME_ERROR'
            };
        }

        // Validate explicitly supplied statefulSessionId consistently across all languages so
        // blank values (e.g., "" or whitespace) never silently fall through to local stateless execution.
        if (params.statefulSessionId !== undefined && params.statefulSessionId.trim().length === 0) {
            return {
                success: false,
                error:
                    'statefulSessionId must be a non-empty string when provided ' +
                    '(omit statefulSessionId for stateless/ephemeral execution).',
                errorType: 'RUNTIME_ERROR',
            };
        }

        // Route Python or stateful sessions to Agent Substrate Golden Snapshot backend
        // without needlessly initializing the local isolated-vm worker pool.
        if (params.language === 'python' || params.statefulSessionId !== undefined) {
            return this.substrateBackend.Execute(params);
        }

        if (params.language !== 'javascript') {
            return {
                success: false,
                error: `Unsupported language: ${params.language}. Supported languages: 'javascript', 'python'.`,
                errorType: 'RUNTIME_ERROR'
            };
        }

        // Auto-initialize local isolated-vm pool only for stateless JavaScript
        if (!this.initialized) {
            await this.Initialize();
        }

        // Clamp caller-supplied resource limits (including AI-filled Execute Code params)
        // so no single execution can monopolize a pooled worker or request an unbounded heap.
        const resolvedLimits = ResolveExecutionLimits({
            timeoutSeconds: params.timeoutSeconds,
            memoryLimitMB: params.memoryLimitMB,
        });
        for (const adj of resolvedLimits.Adjustments) {
            LogStatus(
                `CodeExecutionService adjusted ${adj.Parameter} from ${String(adj.Requested)} to ${adj.Applied} (${adj.Reason})`
            );
        }

        const effectiveParams: CodeExecutionParams = {
            ...params,
            ...(resolvedLimits.TimeoutSeconds !== undefined ? { timeoutSeconds: resolvedLimits.TimeoutSeconds } : {}),
            ...(resolvedLimits.MemoryLimitMB !== undefined ? { memoryLimitMB: resolvedLimits.MemoryLimitMB } : {}),
        };

        // Execute in worker pool
        return this.workerPool.execute(effectiveParams);
    }

    /** @deprecated Use {@link Execute}. */
    async execute(params: CodeExecutionParams): Promise<CodeExecutionResult> {
        return this.Execute(params);
    }

    /**
     * Get worker pool statistics
     *
     * @returns Pool statistics including worker count and queue length
     */
    GetStats() {
        return this.workerPool.getStats();
    }

    /** @deprecated Use {@link GetStats}. */
    getStats() {
        return this.GetStats();
    }

    /**
     * Returns the OS process IDs of active forked worker processes.
     */
    public GetWorkerPids(): number[] {
        return this.workerPool.GetWorkerPids();
    }

    /**
     * Shutdown the service and all worker processes
     *
     * This should be called during application shutdown to gracefully terminate
     * all workers and reject any pending requests.
     */
    async Shutdown(): Promise<void> {
        if (this.initialized) {
            await this.workerPool.shutdown();
            this.initialized = false;
        }
    }

    /** @deprecated Use {@link Shutdown}. */
    async shutdown(): Promise<void> {
        return this.Shutdown();
    }
}
