import { describe, it, expect, vi } from 'vitest';
import { ParallelExecutionCoordinator } from '../ParallelExecutionCoordinator';
import type { ExecutionTask, ExecutionTaskResult, ParallelExecutionProgress, ProgressCallbacksInterface } from '../ParallelExecution';
import type { AIPromptParams, MJAIPromptEntityExtended, MJAIModelEntityExtended } from '@memberjunction/ai-core-plus';

function makeTask(taskId: string, executionGroup: number): ExecutionTask {
  return {
    taskId,
    prompt: { ID: 'prompt-cancel', Name: 'Cancel Test Prompt' } as MJAIPromptEntityExtended,
    model: { ID: `model-${taskId}`, Name: `Model ${taskId}` } as MJAIModelEntityExtended,
    executionGroup,
    priority: 1,
    renderedPrompt: 'hello',
  };
}

describe('ParallelExecutionCoordinator cancellation draining and progress tracking', () => {
  it('drains in-flight tasks on abort, collects all task results across groups, and clears activeTasks without leaking', async () => {
    const coordinator = new ParallelExecutionCoordinator();
    const controller = new AbortController();

    const progressUpdates: ParallelExecutionProgress[] = [];
    const progressCallbacks: ProgressCallbacksInterface = {
      getStreamingConfig: () => ({
        enabled: true,
        callbacks: {
          OnParallelProgress: (progress) => {
            progressUpdates.push(progress);
          },
        },
      }),
    };

    let resolveT0!: (res: ExecutionTaskResult) => void;
    let resolveT1!: (res: ExecutionTaskResult) => void;
    let t0Started!: () => void;
    let t1Started!: () => void;
    const t0Ready = new Promise<void>((r) => { t0Started = r; });
    const t1Ready = new Promise<void>((r) => { t1Started = r; });

    const startedTasks: string[] = [];
    vi.spyOn(
      coordinator as unknown as { executeTask: (params: AIPromptParams, task: ExecutionTask) => Promise<ExecutionTaskResult> },
      'executeTask',
    ).mockImplementation((_params, task) => {
      startedTasks.push(task.taskId);
      if (task.taskId === 't0') {
        t0Started();
        return new Promise<ExecutionTaskResult>((resolve) => {
          resolveT0 = resolve;
        });
      }
      if (task.taskId === 't1') {
        t1Started();
        return new Promise<ExecutionTaskResult>((resolve) => {
          resolveT1 = resolve;
        });
      }
      return Promise.resolve({
        task,
        success: true,
        executionTimeMS: 1,
        startTime: new Date(),
        endTime: new Date(),
      });
    });

    const tasks = [
      makeTask('t0', 0),
      makeTask('t1', 0),
      makeTask('t2', 0),
      makeTask('t3', 1),
      makeTask('t4', 2),
    ];

    let coordinatorSettled = false;
    const runPromise = coordinator
      .executeTasksInParallel(
        { prompt: tasks[0].prompt, verbose: false } as AIPromptParams,
        tasks,
        { maxConcurrentExecutions: 2, maxRetries: 0 },
        undefined,
        controller.signal,
        progressCallbacks,
      )
      .then((res) => {
        coordinatorSettled = true;
        return res;
      });

    // Wait for both t0 and t1 to be in flight concurrently.
    await Promise.all([t0Ready, t1Ready]);
    expect(startedTasks).toEqual(['t0', 't1']);

    // Abort while both t0 and t1 are in flight, then settle t0 first while t1 remains in flight.
    controller.abort();
    resolveT0({
      task: tasks[0],
      success: true,
      executionTimeMS: 10,
      startTime: new Date(),
      endTime: new Date(),
    });

    // Wait a tick: coordinator MUST NOT return while t1 is still in flight!
    await new Promise((r) => setTimeout(r, 20));
    expect(coordinatorSettled).toBe(false);

    // Now settle t1.
    resolveT1({
      task: tasks[1],
      success: false,
      cancelled: true,
      errorMessage: 'Task cancelled',
      executionTimeMS: 20,
      startTime: new Date(),
      endTime: new Date(),
    });

    const result = await runPromise;

    // Never started unstarted tasks after abort.
    expect(startedTasks).toEqual(['t0', 't1']);

    // Every task across all groups is accounted for (no dropped in-flight t1 or skipped group 2).
    const resultIds = result.taskResults.map((r) => r.task.taskId).sort();
    expect(resultIds).toEqual(['t0', 't1', 't2', 't3', 't4']);
    expect(result.successCount).toBe(1);
    expect(result.cancelledCount).toBe(4);

    // Progress tracker has zero leaked activeTasks and every task marked completed.
    expect(progressUpdates.length).toBeGreaterThan(0);
    const finalProgress = progressUpdates[progressUpdates.length - 1];
    expect(finalProgress.activeTasks).toEqual([]);
    expect(finalProgress.completedTasks).toBe(5);
    expect(finalProgress.totalTasks).toBe(5);
    expect(finalProgress.cancelledTasks).toBe(4);
  });

  it.each([
    ['reports a failure whose message contains the word cancelled as a failure', false, 'The upstream order was cancelled'],
    ['reports an aborted task as cancelled', true, 'socket hang up'],
  ])('%s', async (_name, abort, message) => {
    const coordinator = new ParallelExecutionCoordinator();
    const controller = new AbortController();
    vi.spyOn(
      coordinator as unknown as { executeModel: () => Promise<never> },
      'executeModel',
    ).mockImplementation(async () => {
      if (abort) controller.abort();
      throw new Error(message);
    });
    const task = { ...makeTask('t0', 0), cancellationToken: controller.signal };
    const result = await coordinator.executeTasksInParallel(
      { prompt: task.prompt, verbose: false } as AIPromptParams,
      [task],
      { maxConcurrentExecutions: 1, maxRetries: 0 },
    );
    expect(result.taskResults[0].success).toBe(false);
    expect(result.taskResults[0].cancelled ?? false).toBe(abort);
  });
});
