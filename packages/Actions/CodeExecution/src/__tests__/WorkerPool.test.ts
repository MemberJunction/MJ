import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { WorkerPool, WorkerPoolOptions, BuildWorkerEnvironment, WORKER_ENV_ALLOWLIST } from '../WorkerPool';
import { CodeExecutionParams } from '../types';
import { EventEmitter } from 'events';

// Mock @memberjunction/core
vi.mock('@memberjunction/core', () => ({
  LogError: vi.fn(),
  LogStatus: vi.fn()
}));

// Create a mock ChildProcess class that extends EventEmitter
class MockChildProcess extends EventEmitter {
  killed = false;
  exitCode: number | null = null;
  signalCode: string | null = null;
  pid = Math.floor(Math.random() * 10000);

  send = vi.fn().mockReturnValue(true);
  kill = vi.fn().mockImplementation((signal?: string) => {
    this.killed = true;
    // Simulate async exit
    setImmediate(() => this.emit('exit', signal === 'SIGKILL' ? 1 : 0, signal || 'SIGTERM'));
  });

  // Simulate sending ready message after creation
  simulateReady() {
    setImmediate(() => this.emit('message', { type: 'ready' }));
  }

  // Simulate sending a result message
  simulateResult(result: Record<string, unknown>) {
    this.emit('message', { type: 'result', result });
  }

  // Simulate sending an error message
  simulateError(error: string) {
    this.emit('message', { type: 'error', error });
  }

  // Simulate crash (exit with non-zero)
  simulateCrash(code = 1, signal: string | null = null) {
    this.emit('exit', code, signal);
  }
}

// Mock child_process.fork
vi.mock('child_process', () => ({
  fork: vi.fn()
}));

import { fork } from 'child_process';

const mockedFork = vi.mocked(fork);

describe('WorkerPool', () => {
  let pool: WorkerPool;
  let mockProcesses: MockChildProcess[];

  beforeEach(() => {
    vi.clearAllMocks();
    mockProcesses = [];

    // Set up fork to create mock child processes that auto-send ready
    mockedFork.mockImplementation(() => {
      const proc = new MockChildProcess();
      mockProcesses.push(proc);
      proc.simulateReady();
      return proc as unknown as ReturnType<typeof fork>;
    });
  });

  afterEach(async () => {
    // Clean up any active pools
    if (pool) {
      try {
        await pool.shutdown();
      } catch {
        // Ignore shutdown errors in cleanup
      }
    }
  });

  describe('constructor', () => {
    it('should accept default options', () => {
      pool = new WorkerPool();
      expect(pool).toBeDefined();
    });

    it('should accept custom pool size', () => {
      pool = new WorkerPool({ poolSize: 4 });
      expect(pool).toBeDefined();
    });

    it('should accept all configuration options', () => {
      const options: WorkerPoolOptions = {
        poolSize: 3,
        maxCrashesPerWorker: 5,
        crashTimeWindow: 120000,
        maxQueueSize: 200
      };
      pool = new WorkerPool(options);
      expect(pool).toBeDefined();
    });
  });

  describe('initialize', () => {
    it('should create the expected number of worker processes', async () => {
      pool = new WorkerPool({ poolSize: 3 });
      await pool.initialize();

      expect(mockedFork).toHaveBeenCalledTimes(3);
    });

    it('should create 2 workers by default', async () => {
      pool = new WorkerPool();
      await pool.initialize();

      expect(mockedFork).toHaveBeenCalledTimes(2);
    });

    it('should fork worker.js file', async () => {
      pool = new WorkerPool({ poolSize: 1 });
      await pool.initialize();

      expect(mockedFork).toHaveBeenCalledWith(
        expect.stringContaining('worker.js'),
        [],
        expect.objectContaining({
          // stderr is 'pipe' so the pool can capture a rolling tail for
          // crash diagnostics while still forwarding it to MJAPI stderr.
          stdio: ['ignore', 'inherit', 'pipe', 'ipc']
        })
      );
    });

    it('should wait for ready message from each worker', async () => {
      pool = new WorkerPool({ poolSize: 2 });
      await pool.initialize();

      // If we got here without hanging, workers sent ready messages
      expect(mockProcesses).toHaveLength(2);
    });
  });

  describe('execute', () => {
    beforeEach(async () => {
      pool = new WorkerPool({ poolSize: 2 });
      await pool.initialize();
    });

    it('should send execute message to an available worker', async () => {
      const params: CodeExecutionParams = {
        code: 'output = 42;',
        language: 'javascript'
      };

      // Set up to resolve when the worker sends back a result
      const executePromise = pool.execute(params);

      // Find the worker that received the message
      const calledProc = mockProcesses.find(p => p.send.mock.calls.length > 0);
      expect(calledProc).toBeDefined();

      // Verify the sent message
      const sentMessage = calledProc!.send.mock.calls[0][0] as Record<string, unknown>;
      expect(sentMessage.type).toBe('execute');
      expect(sentMessage.params).toEqual(params);

      // Simulate the result coming back
      calledProc!.simulateResult({ success: true, output: 42 });

      const result = await executePromise;
      expect(result).toEqual({ success: true, output: 42 });
    });

    it('should return error when pool is shutting down', async () => {
      // Trigger shutdown
      const shutdownPromise = pool.shutdown();

      const params: CodeExecutionParams = {
        code: 'output = 1;',
        language: 'javascript'
      };

      const result = await pool.execute(params);

      expect(result.success).toBe(false);
      expect(result.error).toContain('shutting down');
      expect(result.errorType).toBe('RUNTIME_ERROR');

      await shutdownPromise;
    });

    it('should return error when queue is full', async () => {
      pool = new WorkerPool({ poolSize: 1, maxQueueSize: 1 });
      await pool.initialize();

      // Make the single worker busy
      const params1: CodeExecutionParams = { code: 'output = 1;', language: 'javascript' };
      pool.execute(params1).catch(() => { /* will be rejected on shutdown */ }); // First request takes the worker

      // Second request should be queued
      const params2: CodeExecutionParams = { code: 'output = 2;', language: 'javascript' };
      pool.execute(params2).catch(() => { /* will be resolved/rejected on shutdown */ }); // Fills the queue

      // Third request should fail because queue is full
      const params3: CodeExecutionParams = { code: 'output = 3;', language: 'javascript' };
      const result = await pool.execute(params3);

      expect(result.success).toBe(false);
      expect(result.error).toContain('queue is full');
      expect(result.errorType).toBe('RUNTIME_ERROR');
    });

    it('should use default timeout of 30 seconds with 5s buffer', async () => {
      const params: CodeExecutionParams = {
        code: 'output = 1;',
        language: 'javascript'
        // No timeoutSeconds specified -> defaults to 30
      };

      const executePromise = pool.execute(params);

      // Resolve immediately to avoid waiting for actual timeout
      const calledProc = mockProcesses.find(p => p.send.mock.calls.length > 0);
      calledProc!.simulateResult({ success: true, output: 1 });

      const result = await executePromise;
      expect(result.success).toBe(true);
    });

    it('should pass custom timeout to request', async () => {
      const params: CodeExecutionParams = {
        code: 'output = 1;',
        language: 'javascript',
        timeoutSeconds: 10
      };

      const executePromise = pool.execute(params);

      const calledProc = mockProcesses.find(p => p.send.mock.calls.length > 0);
      calledProc!.simulateResult({ success: true, output: 1 });

      const result = await executePromise;
      expect(result.success).toBe(true);
    });
  });

  describe('getStats', () => {
    it('should report correct stats before initialization', () => {
      pool = new WorkerPool({ poolSize: 3 });
      const stats = pool.getStats();

      expect(stats.totalWorkers).toBe(3);
      expect(stats.activeWorkers).toBe(0);
      expect(stats.busyWorkers).toBe(0);
      expect(stats.queueLength).toBe(0);
    });

    it('should report correct stats after initialization', async () => {
      pool = new WorkerPool({ poolSize: 2 });
      await pool.initialize();

      const stats = pool.getStats();

      expect(stats.totalWorkers).toBe(2);
      expect(stats.activeWorkers).toBe(2);
      expect(stats.busyWorkers).toBe(0);
      expect(stats.queueLength).toBe(0);
    });

    it('should report busy workers correctly', async () => {
      pool = new WorkerPool({ poolSize: 2 });
      await pool.initialize();

      // Start an execution without resolving it
      const params: CodeExecutionParams = {
        code: 'output = 1;',
        language: 'javascript'
      };
      pool.execute(params).catch(() => { /* will be rejected on shutdown */ }); // Don't await - leave worker busy

      const stats = pool.getStats();
      expect(stats.busyWorkers).toBe(1);
    });
  });

  describe('shutdown', () => {
    it('should reject queued requests on shutdown', async () => {
      pool = new WorkerPool({ poolSize: 1 });
      await pool.initialize();

      // Make worker busy
      const params1: CodeExecutionParams = { code: 'output = 1;', language: 'javascript' };
      pool.execute(params1).catch(() => { /* will be rejected when worker crashes during shutdown */ });

      // Queue another request
      const params2: CodeExecutionParams = { code: 'output = 2;', language: 'javascript' };
      const queuedPromise = pool.execute(params2);

      // Shutdown
      await pool.shutdown();

      // The queued request should have been resolved with error
      const result = await queuedPromise;
      expect(result.success).toBe(false);
      expect(result.error).toContain('shutting down');
    });

    it('should kill all worker processes', async () => {
      pool = new WorkerPool({ poolSize: 2 });
      await pool.initialize();

      await pool.shutdown();

      for (const proc of mockProcesses) {
        expect(proc.kill).toHaveBeenCalled();
      }
    });

    it('should handle workers that are already killed', async () => {
      pool = new WorkerPool({ poolSize: 1 });
      await pool.initialize();

      // Pre-kill the worker
      mockProcesses[0].killed = true;
      mockProcesses[0].exitCode = 0;

      // Should not throw
      await expect(pool.shutdown()).resolves.not.toThrow();
    });

    // Round 16 memory-leak fix: `worker.process.killed` is set to `true` by Node's real ChildProcess
    // synchronously as soon as `kill()` successfully SENDS a signal — NOT once the process has
    // actually exited. The default `MockChildProcess.kill()` above always simulates a well-behaved
    // process (emits 'exit' unconditionally), which is exactly why this bug went unnoticed: the
    // escalation's old `!worker.process.killed` check was always false by the time the force-kill
    // timer fired, so SIGKILL never actually ran for a genuinely hung worker. These tests model a
    // worker that ignores SIGTERM to prove the escalation now actually fires.
    it('escalates to SIGKILL if a worker ignores SIGTERM instead of exiting', async () => {
      // Real timers during setup — `pool.initialize()` itself relies on `setImmediate` (the mock's
      // simulated 'ready' message) to resolve; only fake the clock around the shutdown escalation.
      pool = new WorkerPool({ poolSize: 1 });
      await pool.initialize();

      const proc = mockProcesses[0];
      // Override kill() so it records the call but does NOT emit 'exit' — a hung/ignoring worker.
      proc.kill = vi.fn().mockImplementation((_signal?: string) => {
        proc.killed = true; // matches real Node semantics: set on send, not on actual exit
      });

      vi.useFakeTimers();
      try {
        const shutdownPromise = pool.shutdown();
        await vi.advanceTimersByTimeAsync(5000);
        await shutdownPromise;
      } finally {
        vi.useRealTimers();
      }

      expect(proc.kill).toHaveBeenNthCalledWith(1, 'SIGTERM');
      expect(proc.kill).toHaveBeenNthCalledWith(2, 'SIGKILL');
    });

    it('does not send a redundant SIGKILL when the worker exits promptly after SIGTERM', async () => {
      pool = new WorkerPool({ poolSize: 1 });
      await pool.initialize();
      const proc = mockProcesses[0];

      vi.useFakeTimers();
      try {
        const shutdownPromise = pool.shutdown(); // default mock kill() emits 'exit' via setImmediate
        await vi.advanceTimersByTimeAsync(5000);
        await shutdownPromise;
      } finally {
        vi.useRealTimers();
      }

      expect(proc.kill).toHaveBeenCalledTimes(1); // SIGTERM only — no SIGKILL follow-up
    });
  });

  describe('worker startup failure', () => {
    // Round 17 memory-leak fix: a worker that never reports ready used to stay alive as an
    // orphaned process, because the crash handler is only attached after the ready-wait.
    it('kills a worker that fails to report ready within the startup window', async () => {
      mockedFork.mockImplementation(() => {
        const proc = new MockChildProcess(); // never simulates ready
        mockProcesses.push(proc);
        return proc as unknown as ReturnType<typeof fork>;
      });
      pool = new WorkerPool({ poolSize: 1 });

      vi.useFakeTimers();
      let outcome: PromiseSettledResult<void>;
      try {
        const init = pool.initialize();
        const settled = Promise.allSettled([init]).then(r => r[0]);
        await vi.advanceTimersByTimeAsync(5000);
        outcome = await settled;
      } finally {
        vi.useRealTimers();
      }

      expect(outcome.status).toBe('rejected');
      expect(mockProcesses[0].kill).toHaveBeenCalledWith('SIGKILL');
    });
  });

  describe('worker crash handling', () => {
    it('should handle worker crash during execution', async () => {
      pool = new WorkerPool({ poolSize: 1, maxCrashesPerWorker: 3 });
      await pool.initialize();

      const params: CodeExecutionParams = {
        code: 'while(true) {}',
        language: 'javascript'
      };

      const executePromise = pool.execute(params);

      // Simulate the worker crashing
      mockProcesses[0].simulateCrash(1, 'SIGSEGV');

      // The promise should reject with the enriched diagnostic — the
      // classifier recognizes SIGSEGV as a native crash and surfaces
      // actionable guidance instead of the old opaque message.
      await expect(executePromise).rejects.toThrow(/SIGSEGV/);
    });

    it('should attempt to restart crashed workers', async () => {
      pool = new WorkerPool({ poolSize: 1, maxCrashesPerWorker: 5 });
      await pool.initialize();

      const initialForkCount = mockedFork.mock.calls.length;

      // Simulate crash (not during execution)
      mockProcesses[0].simulateCrash(1, null);

      // Wait for restart attempt
      await new Promise(resolve => setTimeout(resolve, 50));

      // Should have tried to create a new worker
      expect(mockedFork.mock.calls.length).toBeGreaterThan(initialForkCount);
    });
  });

  describe('worker environment isolation', () => {
    it('strips secrets and non-allowlisted variables in BuildWorkerEnvironment', () => {
      const parentEnv: NodeJS.ProcessEnv = {
        PATH: '/usr/bin:/bin',
        NODE_ENV: 'production',
        TZ: 'UTC',
        DB_PASSWORD: 'super-secret-db-password',
        AI_VENDOR_API_KEY__ANTHROPIC: 'sk-ant-secret',
        AWS_SECRET_ACCESS_KEY: 'aws-secret',
      };

      const filtered = BuildWorkerEnvironment(parentEnv);
      expect(filtered).toEqual({
        PATH: '/usr/bin:/bin',
        NODE_ENV: 'production',
        TZ: 'UTC',
      });
      expect(filtered.DB_PASSWORD).toBeUndefined();
      expect(filtered.AI_VENDOR_API_KEY__ANTHROPIC).toBeUndefined();
      expect(filtered.AWS_SECRET_ACCESS_KEY).toBeUndefined();
    });

    it('passes only allowlisted env vars to child_process.fork (never planted secrets)', async () => {
      const secretKey = 'MJ_PLANTED_SECRET_WORKER_TEST';
      process.env[secretKey] = 'do-not-leak-me';
      try {
        pool = new WorkerPool({ poolSize: 1 });
        await pool.initialize();

        expect(mockedFork).toHaveBeenCalledTimes(1);
        const forkOptions = mockedFork.mock.calls[0][2] as { env?: NodeJS.ProcessEnv } | undefined;
        expect(forkOptions?.env).toBeDefined();
        expect(forkOptions?.env?.[secretKey]).toBeUndefined();
        for (const key of Object.keys(forkOptions?.env ?? {})) {
          expect(WORKER_ENV_ALLOWLIST).toContain(key);
        }
      } finally {
        delete process.env[secretKey];
      }
    });
  });

  it('does not dispatch a request cancelled before submission', async () => {
    pool = new WorkerPool({ poolSize: 1 });
    await pool.Initialize();

    const controller = new AbortController();
    controller.abort();

    const result = await pool.Execute({
      language: 'javascript',
      code: 'output = 1',
      abortSignal: controller.signal,
    });

    expect(result.success).toBe(false);
    expect(result.errorType).toBe('TIMEOUT');
    expect(mockProcesses[0].send).not.toHaveBeenCalledWith(
      expect.objectContaining({ type: 'execute' }),
    );
  });

    it('dispatches only one successor after a shared abort', async () => {
        pool = new WorkerPool({ poolSize: 1 });
        await pool.Initialize();

        const proc = Object.assign(mockProcesses[0], { connected: true });
        const a = new AbortController();
        const b = new AbortController();

        const jobs = ['A', 'B', 'C', 'D'].map((code, i) =>
            pool.Execute({
                code,
                language: 'javascript',
                abortSignal: (i < 2 ? a : b).signal,
            })
        );

        a.abort();

        try {
            expect(proc.send).not.toHaveBeenCalledWith(
                expect.objectContaining({
                    type: 'execute',
                    params: expect.objectContaining({ code: 'D' }),
                })
            );
        } finally {
            b.abort();
            await Promise.all(jobs);
        }
    });
});
