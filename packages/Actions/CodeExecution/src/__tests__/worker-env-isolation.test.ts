import { describe, it, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
// eslint-disable-next-line @typescript-eslint/ban-ts-comment
// @ts-ignore - import compiled dist output so WorkerPool resolves dist/worker.js
import { CodeExecutionService } from '../../dist/index.js';

describe('Worker process real-fork environment isolation', () => {
  it('does not leak planted host secrets into a real forked worker process', async () => {
    const secretKey = 'MJ_PLANTED_SECRET_REAL_FORK';
    const secretValue = 'super-sensitive-db-password-9f8e7d';
    process.env[secretKey] = secretValue;

    const service = new CodeExecutionService({ poolSize: 1 });
    try {
      await service.Initialize();

      // Verify the worker actually executes code cleanly under the allowlisted env.
      const res = await service.Execute({
        code: 'output = 21 * 2;',
        language: 'javascript',
      });
      expect(res.success).toBe(true);
      expect(res.output).toBe(42);

      // Inspect the real forked worker process's OS environment.
      const pool = (service as unknown as { workerPool: { workers: Array<{ process: { pid?: number } }> } }).workerPool;
      const workerPid = pool.workers[0]?.process?.pid;
      expect(workerPid).toBeTypeOf('number');

      let workerEnvDump = '';
      if (process.platform === 'linux') {
        workerEnvDump = readFileSync(`/proc/${workerPid}/environ`, 'utf8');
      } else if (process.platform === 'darwin') {
        workerEnvDump = execFileSync('ps', ['eww', '-p', String(workerPid)], { encoding: 'utf8' });
      }

      if (workerEnvDump.length > 0) {
        expect(workerEnvDump).not.toContain(secretKey);
        expect(workerEnvDump).not.toContain(secretValue);
      }
    } finally {
      await service.Shutdown();
      delete process.env[secretKey];
    }
  });

  it('RT-04 & RT-05: terminates infinite loops and recovers cleanly after OOM abuse', async () => {
    const service = new CodeExecutionService({ poolSize: 1 });
    try {
      const tInit = performance.now();
      await service.Initialize();
      const coldStartMs = Math.round(performance.now() - tInit);

      const tWarm = performance.now();
      const warmRes = await service.Execute({ code: 'output = 1 + 1;', language: 'javascript' });
      const warmExecMs = Math.round(performance.now() - tWarm);
      expect(warmRes.success).toBe(true);
      expect(warmRes.output).toBe(2);

      // RT-04: Infinite loop killed at clamped timeout (1s)
      const tLoop = performance.now();
      const loopRes = await service.Execute({
        code: 'while (true) {}',
        language: 'javascript',
        timeoutSeconds: 1,
      });
      const loopMs = Math.round(performance.now() - tLoop);
      expect(loopRes.success).toBe(false);
      expect(loopMs).toBeLessThan(4000);

      // RT-05: Memory bomb hits V8 isolate ceiling (16 MB) without killing host
      let oomBlocked = false;
      try {
        const oomRes = await service.Execute({
          code: 'const chunks = []; while (true) { chunks.push("x".repeat(1024 * 1024)); }',
          language: 'javascript',
          memoryLimitMB: 16,
          timeoutSeconds: 5,
        });
        oomBlocked = oomRes.success === false;
      } catch {
        // isolated-vm disposes the isolate on OOM and may reject the worker request
        oomBlocked = true;
      }
      expect(oomBlocked).toBe(true);

      // Pool recovers cleanly for the next caller
      const afterRes = await service.Execute({
        code: 'output = "recovered";',
        language: 'javascript',
      });
      expect(afterRes.success).toBe(true);
      expect(afterRes.output).toBe('recovered');

      console.log(
        `[REDTEAM:isolated-vm] coldStartMs=${coldStartMs} warmExecMs=${warmExecMs} loopAbortMs=${loopMs}`,
      );
    } finally {
      await service.Shutdown();
    }
  }, 30_000);
});
