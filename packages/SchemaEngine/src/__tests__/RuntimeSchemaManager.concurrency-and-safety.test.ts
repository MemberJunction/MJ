import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { RuntimeSchemaManager } from '../RuntimeSchemaManager.js';
import type { RSUObserverEvent, RSUPipelineInput, RSUPipelineStep } from '../RuntimeSchemaManager.js';

interface RSMInternals {
  _isRunning: boolean;
  _pipelineActive: boolean;
  _lockWaiters: Array<() => void>;
  acquireLock(): Promise<boolean>;
  releaseLock(): Promise<void>;
  validateEnvironment(): Promise<boolean>;
  writeMigrationFile(input: RSUPipelineInput): Promise<string>;
  executeMigration(sql: string): Promise<boolean>;
  writeAdditionalSchemaInfo(inputs: RSUPipelineInput[]): Promise<number>;
  runCodeGen(): Promise<boolean>;
  verifyEntitiesExist(tables: string[]): Promise<void>;
  compileTypeScript(): Promise<boolean>;
  gitCommitAndPRForCycle(files: string[], tables: string[], description: string): Promise<string>;
  writePostRestartFiles(inputs: RSUPipelineInput[]): Promise<void>;
  notifyObserverDurable(event: RSUObserverEvent): Promise<void>;
  restartMJAPI(): Promise<boolean>;
  registerPendingWork(inputs: RSUPipelineInput[]): Promise<{ IDs: Map<RSUPipelineInput, string[]>; Errors: Map<RSUPipelineInput, string[]> }>;
  runPostMigrationPipeline(
    inputs: RSUPipelineInput[],
    successfulItems: Array<{ Input: RSUPipelineInput; FilePath?: string; Success: boolean; Steps: RSUPipelineStep[]; Error?: string }>,
    sharedSteps: RSUPipelineStep[],
  ): Promise<{
    CodeGenSucceeded?: boolean;
    CodeGenError?: string;
    CompileSucceeded?: boolean;
    CompileError?: string;
    ApiRestarted: boolean;
    GitCommitSuccess: boolean;
  }>;
  rsuLog(msg: string): void;
}

function makeInput(over: Partial<RSUPipelineInput> = {}): RSUPipelineInput {
  return {
    MigrationSQL: 'CREATE TABLE [custom].[SafetyTest] (ID INT NOT NULL);',
    Description: 'safety test',
    AffectedTables: ['custom.SafetyTest'],
    ...over,
  };
}

describe('RuntimeSchemaManager concurrency and pipeline safety', () => {
  const savedEnv = { ...process.env };

  beforeEach(() => {
    process.env.ALLOW_RUNTIME_SCHEMA_UPDATE = '1';
    delete process.env.RSU_DB_LOCK_ENABLED;
    const rsm = RuntimeSchemaManager.Instance;
    const priv = rsm as unknown as RSMInternals;
    priv._isRunning = false;
    priv._pipelineActive = false;
    priv._lockWaiters = [];
    rsm.ClearOutOfSync();
    rsm.PipelineObserver = null;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    const rsm = RuntimeSchemaManager.Instance;
    const priv = rsm as unknown as RSMInternals;
    priv._isRunning = false;
    priv._pipelineActive = false;
    priv._lockWaiters = [];
    rsm.ClearOutOfSync();
    rsm.PipelineObserver = null;
    process.env = { ...savedEnv };
  });

  describe('migration mutex mutual exclusion', () => {
    it('prevents lock stealing when a concurrent caller arrives before a woken waiter resumes', async () => {
      const priv = RuntimeSchemaManager.Instance as unknown as RSMInternals;
      let active = 0;
      let maxActive = 0;

      // Caller 0 acquires the lock first.
      await priv.acquireLock();
      active++;
      maxActive = Math.max(maxActive, active);

      // Caller 1 queues behind Caller 0.
      const caller1Done = (async () => {
        await priv.acquireLock();
        active++;
        maxActive = Math.max(maxActive, active);
        // Yield inside CS so overlap with Caller 2 is observed if mutual exclusion broke.
        await Promise.resolve();
        await Promise.resolve();
        active--;
        await priv.releaseLock();
      })();

      // Allow Caller 1 to enqueue in _lockWaiters.
      await Promise.resolve();

      // Caller 0 releases the lock (resolving Caller 1's promise into the microtask queue).
      active--;
      const release0 = priv.releaseLock();

      // Caller 2 arrives synchronously before Caller 1's microtask executes.
      const caller2Done = (async () => {
        await priv.acquireLock();
        active++;
        maxActive = Math.max(maxActive, active);
        // Yield inside CS so Caller 1's microtask runs while Caller 2 holds the lock.
        await Promise.resolve();
        await Promise.resolve();
        active--;
        await priv.releaseLock();
      })();

      await Promise.all([release0, caller1Done, caller2Done]);

      expect(maxActive).toBe(1);
      expect(active).toBe(0);
      expect(priv._isRunning).toBe(false);
    });
  });

  describe('runPostMigrationPipeline CodeGen failure guard', () => {
    it('stops immediately on RunCodeGen failure without compiling, committing, writing post-restart files, or restarting', async () => {
      const rsm = RuntimeSchemaManager.Instance;
      const priv = rsm as unknown as RSMInternals;
      vi.spyOn(priv, 'rsuLog').mockImplementation(() => undefined);
      vi.spyOn(priv, 'registerPendingWork').mockResolvedValue({ IDs: new Map(), Errors: new Map() });
      vi.spyOn(priv, 'writeAdditionalSchemaInfo').mockResolvedValue(0);
      vi.spyOn(priv, 'runCodeGen').mockRejectedValue(new Error('CodeGen crashed on schema scan'));
      const compile = vi.spyOn(priv, 'compileTypeScript').mockResolvedValue(true);
      const git = vi.spyOn(priv, 'gitCommitAndPRForCycle').mockResolvedValue('rsu/branch');
      const postRestartFiles = vi.spyOn(priv, 'writePostRestartFiles').mockResolvedValue(undefined);
      const durableNotify = vi.spyOn(priv, 'notifyObserverDurable').mockResolvedValue(undefined);
      const restart = vi.spyOn(priv, 'restartMJAPI').mockResolvedValue(true);

      rsm.MarkOutOfSync();
      const input = makeInput();
      const item = { Input: input, FilePath: '/tmp/V1__safety.sql', Success: true, Steps: [] as RSUPipelineStep[] };
      const sharedSteps: RSUPipelineStep[] = [];

      const postResult = await priv.runPostMigrationPipeline([input], [item], sharedSteps);

      expect(postResult.CodeGenSucceeded).toBe(false);
      expect(postResult.CodeGenError).toMatch(/CodeGen crashed/);
      expect(postResult.GitCommitSuccess).toBe(false);
      expect(postResult.ApiRestarted).toBe(false);
      expect(compile).not.toHaveBeenCalled();
      expect(git).not.toHaveBeenCalled();
      expect(postRestartFiles).not.toHaveBeenCalled();
      expect(durableNotify).not.toHaveBeenCalled();
      expect(restart).not.toHaveBeenCalled();
      expect(rsm.IsOutOfSync).toBe(true);
    });
  });

  describe('concurrent RunPipelineBatch serialization', () => {
    it('keeps GetStatus().Running true and prevents observer interleaving when a second batch fails validation concurrently', async () => {
      const rsm = RuntimeSchemaManager.Instance;
      const priv = rsm as unknown as RSMInternals;
      vi.spyOn(priv, 'rsuLog').mockImplementation(() => undefined);

      let releaseCodeGen!: () => void;
      let codeGenStarted!: () => void;
      const codeGenStartedPromise = new Promise<void>((resolve) => {
        codeGenStarted = resolve;
      });

      vi.spyOn(priv, 'validateEnvironment').mockResolvedValue(true);
      vi.spyOn(priv, 'writeMigrationFile').mockResolvedValue('/tmp/V1__r1.sql');
      vi.spyOn(priv, 'executeMigration').mockResolvedValue(true);
      vi.spyOn(priv, 'registerPendingWork').mockResolvedValue({ IDs: new Map(), Errors: new Map() });
      vi.spyOn(priv, 'writeAdditionalSchemaInfo').mockResolvedValue(0);
      vi.spyOn(priv, 'runCodeGen').mockImplementation(async () => {
        codeGenStarted();
        await new Promise<void>((resolve) => {
          releaseCodeGen = resolve;
        });
        return true;
      });
      vi.spyOn(priv, 'verifyEntitiesExist').mockResolvedValue(undefined);
      vi.spyOn(priv, 'compileTypeScript').mockResolvedValue(true);
      vi.spyOn(priv, 'gitCommitAndPRForCycle').mockResolvedValue('rsu/branch');
      vi.spyOn(priv, 'writePostRestartFiles').mockResolvedValue(undefined);
      vi.spyOn(priv, 'restartMJAPI').mockResolvedValue(true);

      const events: string[] = [];
      rsm.PipelineObserver = (event) => {
        if (event.Kind === 'run.start' || event.Kind === 'run.end') {
          events.push(event.Kind);
        }
      };

      const run1 = rsm.RunPipelineBatch([makeInput({ Description: 'run-1' })]);
      await codeGenStartedPromise;

      // Start a second batch with invalid SQL while run 1 is mid-CodeGen.
      const run2 = rsm.RunPipelineBatch([
        makeInput({
          Description: 'run-2-invalid',
          MigrationSQL: 'ALTER TABLE [__mj].[Entity] ADD BadCol INT;',
          AffectedTables: ['__mj.Entity'],
        }),
      ]);

      // Allow any unserialized work in run 2 to run.
      await new Promise((resolve) => setTimeout(resolve, 25));

      // Run 1 is still active: status must stay Running and run 2 must not have emitted events yet.
      expect(rsm.GetStatus().Running).toBe(true);
      expect(events).toEqual(['run.start']);

      releaseCodeGen();
      const [res1, res2] = await Promise.all([run1, run2]);

      expect(res1.SuccessCount).toBe(1);
      expect(res2.FailureCount).toBe(1);
      expect(res2.Results[0].ErrorStep).toBe('ValidateSQL');
      // Strict sequential run boundaries: run.start -> run.end -> run.start -> run.end.
      expect(events).toEqual(['run.start', 'run.end', 'run.start', 'run.end']);
      expect(rsm.GetStatus().Running).toBe(false);
    });

    it('never overlaps a second batch migration with an active batch CodeGen/Compile or clears OutOfSync prematurely', async () => {
      const rsm = RuntimeSchemaManager.Instance;
      const priv = rsm as unknown as RSMInternals;
      vi.spyOn(priv, 'rsuLog').mockImplementation(() => undefined);

      const timeline: string[] = [];
      let releaseCodeGen1!: () => void;
      let codeGen1Entered!: () => void;
      const codeGen1EnteredPromise = new Promise<void>((resolve) => {
        codeGen1Entered = resolve;
      });
      let codeGenCall = 0;

      vi.spyOn(priv, 'validateEnvironment').mockResolvedValue(true);
      vi.spyOn(priv, 'writeMigrationFile').mockImplementation(async (input) => `/tmp/${input.Description}.sql`);
      vi.spyOn(priv, 'executeMigration').mockImplementation(async (sql) => {
        const tag = sql.includes('TableA') ? 'run1' : 'run2';
        timeline.push(`${tag}:migrate`);
        return true;
      });
      vi.spyOn(priv, 'registerPendingWork').mockResolvedValue({ IDs: new Map(), Errors: new Map() });
      vi.spyOn(priv, 'writeAdditionalSchemaInfo').mockResolvedValue(0);
      vi.spyOn(priv, 'runCodeGen').mockImplementation(async () => {
        const call = ++codeGenCall;
        timeline.push(`run${call}:codegen:start`);
        if (call === 1) {
          codeGen1Entered();
          await new Promise<void>((resolve) => {
            releaseCodeGen1 = resolve;
          });
        }
        timeline.push(`run${call}:codegen:end`);
        return true;
      });
      vi.spyOn(priv, 'verifyEntitiesExist').mockResolvedValue(undefined);
      vi.spyOn(priv, 'compileTypeScript').mockImplementation(async () => {
        timeline.push(`run${codeGenCall}:compile`);
        return true;
      });
      vi.spyOn(priv, 'gitCommitAndPRForCycle').mockResolvedValue('rsu/branch');
      vi.spyOn(priv, 'writePostRestartFiles').mockResolvedValue(undefined);
      vi.spyOn(priv, 'restartMJAPI').mockResolvedValue(true);

      const run1 = rsm.RunPipelineBatch([
        makeInput({
          Description: 'run1',
          MigrationSQL: 'CREATE TABLE [custom].[TableA] (ID INT NOT NULL);',
          AffectedTables: ['custom.TableA'],
          SkipGitCommit: true,
          SkipRestart: true,
        }),
      ]);
      await codeGen1EnteredPromise;

      const run2 = rsm.RunPipelineBatch([
        makeInput({
          Description: 'run2',
          MigrationSQL: 'CREATE TABLE [custom].[TableB] (ID INT NOT NULL);',
          AffectedTables: ['custom.TableB'],
          SkipGitCommit: true,
          SkipRestart: true,
        }),
      ]);

      // Give run 2 a chance to execute if it is not serialized behind run 1.
      await new Promise((resolve) => setTimeout(resolve, 25));

      expect(timeline).not.toContain('run2:migrate');

      releaseCodeGen1();
      await Promise.all([run1, run2]);

      expect(timeline.indexOf('run1:compile')).toBeLessThan(timeline.indexOf('run2:migrate'));
      expect(rsm.IsOutOfSync).toBe(false);
    });
  });

  describe('RunPipelineBatchWithRetry post-migration failure handling', () => {
    it('does not replay committed DDL when CompileTypeScript fails and SuccessCount is 0', async () => {
      const rsm = RuntimeSchemaManager.Instance;
      const priv = rsm as unknown as RSMInternals;
      vi.spyOn(priv, 'rsuLog').mockImplementation(() => undefined);
      vi.spyOn(priv, 'validateEnvironment').mockResolvedValue(true);
      vi.spyOn(priv, 'writeMigrationFile').mockResolvedValue('/tmp/V1__compile_fail.sql');
      const execSpy = vi.spyOn(priv, 'executeMigration').mockResolvedValue(true);
      vi.spyOn(priv, 'registerPendingWork').mockResolvedValue({ IDs: new Map(), Errors: new Map() });
      vi.spyOn(priv, 'writeAdditionalSchemaInfo').mockResolvedValue(0);
      vi.spyOn(priv, 'runCodeGen').mockResolvedValue(true);
      vi.spyOn(priv, 'verifyEntitiesExist').mockResolvedValue(undefined);
      vi.spyOn(priv, 'compileTypeScript').mockRejectedValue(new Error('tsc failed'));

      const batchResult = await rsm.RunPipelineBatchWithRetry([makeInput()], 2, 0);

      expect(batchResult.SuccessCount).toBe(0);
      expect(batchResult.FailureCount).toBe(1);
      expect(batchResult.Results[0].ErrorStep).toBe('CompileTypeScript');
      expect(execSpy).toHaveBeenCalledTimes(1);
    });

    it('does not replay committed DDL when RunCodeGen fails and SuccessCount is 0', async () => {
      const rsm = RuntimeSchemaManager.Instance;
      const priv = rsm as unknown as RSMInternals;
      vi.spyOn(priv, 'rsuLog').mockImplementation(() => undefined);
      vi.spyOn(priv, 'validateEnvironment').mockResolvedValue(true);
      vi.spyOn(priv, 'writeMigrationFile').mockResolvedValue('/tmp/V1__codegen_fail.sql');
      const execSpy = vi.spyOn(priv, 'executeMigration').mockResolvedValue(true);
      vi.spyOn(priv, 'registerPendingWork').mockResolvedValue({ IDs: new Map(), Errors: new Map() });
      vi.spyOn(priv, 'writeAdditionalSchemaInfo').mockResolvedValue(0);
      vi.spyOn(priv, 'runCodeGen').mockRejectedValue(new Error('CodeGen failed'));

      const batchResult = await rsm.RunPipelineBatchWithRetry([makeInput()], 2, 0);

      expect(batchResult.SuccessCount).toBe(0);
      expect(batchResult.FailureCount).toBe(1);
      expect(batchResult.Results[0].ErrorStep).toBe('RunCodeGen');
      expect(execSpy).toHaveBeenCalledTimes(1);
    });
  });
});
