import { ConfiguredPIIPolicy } from './PIIEgressInterceptor.js';
import { GetPIIAudit } from './PIIPromptMessages.js';
import { LogError, LogStatus, UserInfo, type IMetadataProvider } from '@memberjunction/core';
import { UUIDsEqual, RegisterClass } from '@memberjunction/global';
import { ChatResult, ChatMessageRole, ChatMessage, ErrorAnalyzer } from '@memberjunction/ai';
import { MJAIPromptEntityExtended, MJAIPromptRunEntityExtended } from '@memberjunction/ai-core-plus';
import {
  ExecutionTask,
  ExecutionTaskResult,
  ExecutionGroup,
  ParallelExecutionConfig,
  ParallelExecutionResult,
  ResultSelectionConfig,
  ParallelExecutionProgress,
  TokenUsageUpdate,
  ProgressCallbacksInterface,
  IParallelExecutionCoordinator,
  JudgeRanking,
} from './ParallelExecution';
import { AIEngine } from '@memberjunction/aiengine';
import { AIPromptParams, GetPromptRunLogEntityObject, ResolvePromptRunUserID, type AIPromptExecutionScope } from '@memberjunction/ai-core-plus';
import { AIPromptRunner } from './AIPromptRunner';
import { IsSecondaryProviderRelativeToEngine } from './SecondaryProviderTemplateHelper';

/**
 * Helper class for tracking parallel execution progress
 */
class ParallelProgressTracker {
  private totalTasks: number;
  private completedTasks: number = 0;
  private successfulTasks: number = 0;
  private failedTasks: number = 0;
  private cancelledTasks: number = 0;
  private currentGroup: number = 0;
  private totalGroups: number;
  private activeTasks: string[] = [];
  private totalTokenUsage: TokenUsageUpdate = {};
  private startTime: Date;
  private progressCallbacks: ProgressCallbacksInterface | null;

  constructor(totalTasks: number, totalGroups: number, progressCallbacks: ProgressCallbacksInterface | null) {
    this.totalTasks = totalTasks;
    this.totalGroups = totalGroups;
    this.startTime = new Date();
    this.progressCallbacks = progressCallbacks;
  }

  UpdateProgress(currentGroup: number): void {
    this.currentGroup = currentGroup;
    this.sendProgressUpdate();
  }

  /** @deprecated Use {@link UpdateProgress}. */
  updateProgress(currentGroup: number): void {
    return this.UpdateProgress(currentGroup);
  }

  AddActiveTask(taskId: string): void {
    if (!this.activeTasks.includes(taskId)) {
      this.activeTasks.push(taskId);
    }
  }

  /** @deprecated Use {@link AddActiveTask}. */
  addActiveTask(taskId: string): void {
    return this.AddActiveTask(taskId);
  }

  RemoveActiveTask(taskId: string): void {
    const index = this.activeTasks.indexOf(taskId);
    if (index > -1) {
      this.activeTasks.splice(index, 1);
    }
  }

  /** @deprecated Use {@link RemoveActiveTask}. */
  removeActiveTask(taskId: string): void {
    return this.RemoveActiveTask(taskId);
  }

  TaskCompleted(result: ExecutionTaskResult): void {
    this.completedTasks++;
    this.RemoveActiveTask(result.task.taskId);

    if (result.success) {
      this.successfulTasks++;
      if (result.tokensUsed) {
        this.totalTokenUsage.totalTokens = (this.totalTokenUsage.totalTokens || 0) + result.tokensUsed;
      }
    } else if (result.cancelled) {
      this.cancelledTasks++;
    } else {
      this.failedTasks++;
    }

    // Send task completion update if enabled
    if (this.progressCallbacks?.getStreamingConfig()?.enabled) {
      const config = this.progressCallbacks.getStreamingConfig();
      if (config.callbacks?.OnTaskComplete) {
        config.callbacks.OnTaskComplete(result, this.getCurrentProgress());
      }
    }

    this.sendProgressUpdate();
  }

  /** @deprecated Use {@link TaskCompleted}. */
  taskCompleted(result: ExecutionTaskResult): void {
    return this.TaskCompleted(result);
  }

  private getCurrentProgress(): ParallelExecutionProgress {
    return {
      completedTasks: this.completedTasks,
      totalTasks: this.totalTasks,
      successfulTasks: this.successfulTasks,
      failedTasks: this.failedTasks,
      cancelledTasks: this.cancelledTasks,
      currentGroup: this.currentGroup,
      totalGroups: this.totalGroups,
      totalTokenUsage: this.totalTokenUsage,
      totalElapsedTimeMS: new Date().getTime() - this.startTime.getTime(),
      activeTasks: [...this.activeTasks],
    };
  }

  private sendProgressUpdate(): void {
    if (this.progressCallbacks?.getStreamingConfig()?.enabled) {
      const config = this.progressCallbacks.getStreamingConfig();
      if (config.callbacks?.OnParallelProgress) {
        config.callbacks.OnParallelProgress(this.getCurrentProgress());
      }
    }
  }
}

/**
 * Coordinates parallel execution of AI prompt tasks across multiple models and execution groups.
 *
 * This class manages the complex orchestration of:
 * - Grouping tasks by execution group
 * - Sequential execution of groups with parallel execution within groups
 * - Result aggregation and selection
 * - Error handling and partial result collection
 * - Performance monitoring and metrics collection
 * - Real-time progress tracking and streaming updates
 */
/**
 * Coordinates parallel multi-model prompt execution.
 *
 * SUBCLASSES {@link AIPromptRunner} purely to REUSE its execution primitives — most importantly the
 * `protected executeModel`, which owns credential resolution, driver selection, ChatParams
 * construction, prefill, media handling, and streaming. Each parallel task delegates to that ONE
 * method (see {@link executeSingleTask}) instead of re-implementing it, so the parallel and
 * single-model paths can never drift. The coordinator only adds task fan-out, grouping, timeouts,
 * result selection, and child-run tracking on top.
 *
 * Registered under the base class with a dedicated key so {@link AIPromptRunner.ParallelCoordinator}
 * can instantiate it via the ClassFactory without a static (circular) import.
 */
@RegisterClass(AIPromptRunner, 'ParallelExecutionCoordinator')
export class ParallelExecutionCoordinator extends AIPromptRunner implements IParallelExecutionCoordinator {
  private readonly _defaultConfig: ParallelExecutionConfig;

  /**
   * Creates a new parallel execution coordinator with default configuration.
   */
  constructor() {
    super();
    this._defaultConfig = {
      maxConcurrentExecutions: 5,
      taskTimeoutMS: 30000, // 30 seconds
      failFast: false,
      collectPartialResults: true,
      maxRetries: 3,
      retryDelayMS: 1000,
    };
  }

  /**
   * Executes multiple tasks in parallel according to their execution groups.
   *
   * Tasks are grouped by their executionGroup property and executed sequentially by group.
   * Within each group, tasks are executed in parallel up to the concurrency limit.
   *
   * @param tasks - Array of execution tasks to process
   * @param config - Optional configuration to override defaults
   * @param parentPromptRunId - Optional parent prompt run ID for hierarchical logging
   * @param cancellationToken - Optional cancellation token to abort execution
   * @param progressCallbacks - Optional callbacks for progress tracking
   * @returns Promise<ParallelExecutionResult> - Aggregated results from all executions
   */
  public async executeTasksInParallel(
    params: AIPromptParams,
    tasks: ExecutionTask[],
    config?: Partial<ParallelExecutionConfig>,
    parentPromptRunId?: string,
    cancellationToken?: AbortSignal,
    progressCallbacks?: ProgressCallbacksInterface, // Using interface to avoid circular dependency
  ): Promise<ParallelExecutionResult> {
    const startTime = new Date();
    const executionConfig = { ...this._defaultConfig, ...config };

    // Check for cancellation at the start
    if (cancellationToken?.aborted) {
      LogStatus('Parallel execution cancelled before starting');
      return {
        success: false,
        taskResults: [],
        groupResults: new Map(),
        totalExecutionTimeMS: 0,
        successCount: 0,
        failureCount: 0,
        cancelledCount: tasks.length,
        totalTokensUsed: 0,
        errors: ['Execution was cancelled before starting'],
        startTime,
        endTime: new Date(),
      };
    }

    LogStatus(`Starting parallel execution of ${tasks.length} tasks with config: ${JSON.stringify(executionConfig)}`);

    try {
      // Propagate cancellation token to all tasks
      if (cancellationToken) {
        tasks.forEach((task) => {
          task.cancellationToken = cancellationToken;
        });
      }

      // Group tasks by execution group
      const executionGroups = this.groupTasksByExecutionGroup(tasks);

      // Initialize progress tracker
      const progressTracker = new ParallelProgressTracker(tasks.length, executionGroups.length, progressCallbacks);

      // Execute groups sequentially, tasks within groups in parallel
      const allResults = await this.executeGroupsSequentially(params, executionGroups, executionConfig, parentPromptRunId, cancellationToken, progressTracker);

      // Aggregate results and calculate metrics
      const result = this.aggregateResults(allResults, startTime, new Date());

      LogStatus(
        `Parallel execution completed: ${result.successCount}/${tasks.length} tasks successful, ${result.failureCount} failed, ${result.cancelledCount} cancelled`,
      );
      return result;
    } catch (error) {
      LogError(`Parallel execution failed: ${error.message}`);

      return {
        success: false,
        taskResults: [],
        groupResults: new Map(),
        totalExecutionTimeMS: new Date().getTime() - startTime.getTime(),
        successCount: 0,
        failureCount: tasks.length,
        cancelledCount: 0,
        totalTokensUsed: 0,
        errors: [error.message],
        startTime,
        endTime: new Date(),
      };
    }
  }

  /**
   * Selects the best result from multiple parallel execution results.
   *
   * Uses various strategies to determine which result should be considered
   * the "best" output from the parallel executions.
   *
   * @param results - Array of successful execution results to choose from
   * @param config - Configuration for result selection method
   * @param parentPromptRunId - Optional parent prompt run ID for hierarchical logging
   * @param executionScope - The parallel prompt's {@link AIPromptExecutionScope}; a `PromptSelector`
   *   judge runs under it, so it spends the same credentials the candidates did
   * @returns Promise<ExecutionTaskResult | null> - The selected best result, or null if none suitable
   */
  public async selectBestResult(
    results: ExecutionTaskResult[],
    config: ResultSelectionConfig,
    parentPromptRunId?: string,
    cancellationToken?: AbortSignal,
    contextUser?: UserInfo,
    executionScope?: AIPromptExecutionScope,
  ): Promise<ExecutionTaskResult | null> {
    if (results.length === 0) {
      return null;
    }

    if (results.length === 1) {
      return results[0];
    }

    LogStatus(`Selecting best result from ${results.length} candidates using method: ${config.method}`);

    switch (config.method) {
      case 'First':
        return this.selectFirstResult(results);

      case 'Random':
        return this.selectRandomResult(results);

      case 'PromptSelector':
        return await this.selectResultWithPrompt(results, config.selectorPromptId!, parentPromptRunId, cancellationToken, contextUser, executionScope);

      case 'Consensus':
        return this.selectConsensusResult(results);

      default:
        LogError(`Unknown result selection method: ${config.method}`);
        return results[0];
    }
  }

  /**
   * Groups execution tasks by their execution group number.
   * Tasks with the same group number will be executed in parallel.
   *
   * @param tasks - Array of tasks to group
   * @returns ExecutionGroup[] - Sorted array of execution groups
   */
  private groupTasksByExecutionGroup(tasks: ExecutionTask[]): ExecutionGroup[] {
    const groupMap = new Map<number, ExecutionTask[]>();

    // Group tasks by execution group number
    for (const task of tasks) {
      const groupNumber = task.executionGroup;
      if (!groupMap.has(groupNumber)) {
        groupMap.set(groupNumber, []);
      }
      groupMap.get(groupNumber)!.push(task);
    }

    // Convert to ExecutionGroup array and sort by group number
    const groups: ExecutionGroup[] = [];
    for (const [groupNumber, groupTasks] of groupMap) {
      // Sort tasks within group by priority (higher priority first)
      groupTasks.sort((a, b) => b.priority - a.priority);

      groups.push({
        GroupNumber: groupNumber,
        Tasks: groupTasks,
      });
    }

    // Sort groups by group number (execute in ascending order)
    groups.sort((a, b) => a.GroupNumber - b.GroupNumber);

    LogStatus(`Grouped ${tasks.length} tasks into ${groups.length} execution groups`);
    return groups;
  }

  /**
   * Executes execution groups sequentially, with parallel execution within each group.
   *
   * @param groups - Array of execution groups to process
   * @param config - Execution configuration
   * @param parentPromptRunId - Optional parent prompt run ID for tracking
   * @param cancellationToken - Optional cancellation token to abort execution
   * @param progressTracker - Progress tracker for monitoring execution
   * @returns Promise<ExecutionTaskResult[]> - All task results from all groups
   */
  private async executeGroupsSequentially(
    params: AIPromptParams,
    groups: ExecutionGroup[],
    config: ParallelExecutionConfig,
    parentPromptRunId?: string,
    cancellationToken?: AbortSignal,
    progressTracker?: ParallelProgressTracker,
  ): Promise<ExecutionTaskResult[]> {
    const allResults: ExecutionTaskResult[] = [];

    for (const group of groups) {
      // Check for cancellation before each group
      if (cancellationToken?.aborted) {
        LogStatus(`Group execution cancelled at group ${group.GroupNumber}`);
        // Create cancelled results for remaining tasks in this group
        for (const task of group.Tasks) {
          const cancelledResult: ExecutionTaskResult = {
            task,
            success: false,
            cancelled: true,
            errorMessage: 'Task cancelled',
            executionTimeMS: 0,
            startTime: new Date(),
            endTime: new Date(),
          };
          allResults.push(cancelledResult);
          progressTracker?.TaskCompleted(cancelledResult);
        }
        continue;
      }

      LogStatus(`Executing group ${group.GroupNumber} with ${group.Tasks.length} tasks`);

      // Update progress tracker for current group
      progressTracker?.updateProgress(group.GroupNumber);

      const groupResults = await this.executeGroupInParallel(params, group, config, parentPromptRunId, cancellationToken, progressTracker);
      allResults.push(...groupResults);

      // Check if we should fail fast
      if (config.failFast && groupResults.some((r) => !r.success)) {
        const failedTasks = groupResults.filter((r) => !r.success);
        LogError(`Failing fast due to ${failedTasks.length} failed tasks in group ${group.GroupNumber}`);
        break;
      }
    }

    return allResults;
  }

  /**
   * Executes all tasks within a single execution group in parallel.
   *
   * @param group - The execution group to process
   * @param config - Execution configuration
   * @param parentPromptRunId - Optional parent prompt run ID for tracking
   * @param cancellationToken - Optional cancellation token to abort execution
   * @param progressTracker - Progress tracker for monitoring execution
   * @returns Promise<ExecutionTaskResult[]> - Results from all tasks in the group
   */
  private async executeGroupInParallel(
    params: AIPromptParams,
    group: ExecutionGroup,
    config: ParallelExecutionConfig,
    parentPromptRunId?: string,
    cancellationToken?: AbortSignal,
    progressTracker?: ParallelProgressTracker,
  ): Promise<ExecutionTaskResult[]> {
    const maxConcurrent = Math.min(config.maxConcurrentExecutions, group.Tasks.length);
    const results: ExecutionTaskResult[] = [];
    const executing: Array<{
      readonly Index: number;
      readonly Task: ExecutionTask;
      readonly Promise: Promise<{ readonly Index: number; readonly Result: ExecutionTaskResult }>;
    }> = [];

    let taskIndex = 0;
    let executionOrder = 0;
    let slotSeq = 0;

    // Process tasks with concurrency limit
    while (taskIndex < group.Tasks.length || executing.length > 0) {
      // Check for cancellation
      if (cancellationToken?.aborted) {
        LogStatus(`Task execution cancelled in group ${group.GroupNumber}`);
        // Cancel remaining unstarted tasks
        while (taskIndex < group.Tasks.length) {
          const task = group.Tasks[taskIndex++];
          const cancelledResult: ExecutionTaskResult = {
            task,
            success: false,
            cancelled: true,
            errorMessage: 'Task cancelled',
            executionTimeMS: 0,
            startTime: new Date(),
            endTime: new Date(),
          };
          results.push(cancelledResult);
          progressTracker?.TaskCompleted(cancelledResult);
        }

        // Drain all in-flight tasks before returning so promises settle and activeTasks is cleared
        if (executing.length > 0) {
          const settled = await Promise.allSettled(executing.map((entry) => entry.Promise));
          for (let i = 0; i < settled.length; i++) {
            const outcome = settled[i];
            if (outcome.status === 'fulfilled') {
              results.push(outcome.value.Result);
              progressTracker?.TaskCompleted(outcome.value.Result);
            } else {
              const failedResult: ExecutionTaskResult = {
                task: executing[i].Task,
                success: false,
                cancelled: true,
                errorMessage: outcome.reason instanceof Error ? outcome.reason.message : String(outcome.reason),
                executionTimeMS: 0,
                startTime: new Date(),
                endTime: new Date(),
              };
              results.push(failedResult);
              progressTracker?.TaskCompleted(failedResult);
            }
          }
          executing.length = 0;
        }
        break;
      }

      // Start new tasks up to concurrency limit
      while (executing.length < maxConcurrent && taskIndex < group.Tasks.length) {
        const task = group.Tasks[taskIndex++];
        progressTracker?.addActiveTask(task.taskId);
        const mySlot = ++slotSeq;
        const promise = this.executeTask(params, task, config, parentPromptRunId, executionOrder++).then((Result) => ({
          Index: mySlot,
          Result,
        }));
        executing.push({ Index: mySlot, Task: task, Promise: promise });
      }

      // Wait for at least one task to complete
      if (executing.length > 0) {
        const settled = await Promise.race(executing.map((entry) => entry.Promise));
        results.push(settled.Result);

        // Notify progress tracker of task completion
        progressTracker?.taskCompleted(settled.Result);

        // Remove completed task from executing array
        const completedIndex = executing.findIndex((entry) => entry.Index === settled.Index);
        if (completedIndex !== -1) {
          executing.splice(completedIndex, 1);
        }
      }
    }

    const successfulResults = results.filter((r) => r.success);
    const cancelledResults = results.filter((r) => r.cancelled);
    LogStatus(`Group ${group.GroupNumber} completed: ${successfulResults.length}/${results.length} successful, ${cancelledResults.length} cancelled`);
    return results;
  }

  /**
   * Executes a single task with retry logic and timeout handling.
   *
   * @param task - The execution task to process
   * @param config - Execution configuration
   * @param parentPromptRunId - Optional parent prompt run ID for hierarchical logging
   * @param executionOrder - Execution order for this task
   * @returns Promise<ExecutionTaskResult> - Result of the task execution
   */
  private async executeTask(
    params: AIPromptParams,
    task: ExecutionTask,
    config: ParallelExecutionConfig,
    parentPromptRunId?: string,
    executionOrder?: number,
  ): Promise<ExecutionTaskResult> {
    const startTime = new Date();
    let lastError: Error | null = null;

    // Attempt execution with retries
    for (let attempt = 0; attempt <= config.maxRetries; attempt++) {
      try {
        // Check for cancellation before each attempt
        if (task.cancellationToken?.aborted) {
          const endTime = new Date();
          LogStatus(`Task ${task.taskId} cancelled before attempt ${attempt + 1}`);
          return {
            task,
            success: false,
            cancelled: true,
            errorMessage: 'Task cancelled',
            executionTimeMS: endTime.getTime() - startTime.getTime(),
            startTime,
            endTime,
          };
        }

        if (attempt > 0) {
          // Apply retry delay
          await this.delay(config.retryDelayMS * attempt);
          LogStatus(`Retrying task ${task.taskId}, attempt ${attempt + 1}/${config.maxRetries + 1}`);
        }

        const result = await this.executeSingleTask(params, task, config.taskTimeoutMS, parentPromptRunId, executionOrder);
        result.startTime = startTime;
        result.endTime = new Date();

        return result;
      } catch (error) {
        lastError = error;
        LogError(`Task ${task.taskId} attempt ${attempt + 1} failed: ${error.message}`);

        // Don't retry if this was the last attempt
        if (attempt === config.maxRetries) {
          break;
        }
      }
    }

    // All attempts failed
    const endTime = new Date();
    return {
      task,
      success: false,
      errorMessage: lastError?.message || 'Unknown error',
      executionTimeMS: endTime.getTime() - startTime.getTime(),
      startTime,
      endTime,
    };
  }

  /**
   * Executes a single task without retry logic.
   *
   * @param task - The execution task to process
   * @param timeoutMS - Timeout for the execution in milliseconds
   * @param parentPromptRunId - Optional parent prompt run ID for hierarchical logging
   * @param executionOrder - Execution order for this task
   * @returns Promise<ExecutionTaskResult> - Result of the task execution
   */
  private async executeSingleTask(params: AIPromptParams, task: ExecutionTask, timeoutMS: number, parentPromptRunId?: string, executionOrder?: number): Promise<ExecutionTaskResult> {
    const startTime = new Date();
    let childPromptRun: MJAIPromptRunEntityExtended | null = null;

    // Task-level streaming callbacks (LLM lifecycle). OnContent is bridged into executeModel via
    // params.onStreaming (see buildPerTaskParams); OnComplete/OnError are fired here since the
    // coordinator owns the task's success/failure transition.
    const streamCbs = task.streamingConfig?.enabled ? task.streamingConfig.callbacks : undefined;

    try {
      const omitRunLog = params.OmitResultAndMessagesInRunLog === true || !!ConfiguredPIIPolicy(params, task.prompt);
      const effectiveProvider = this.resolveEffectiveProvider(params);
      // Create child prompt run log if parent ID is provided
      if (parentPromptRunId) {
        childPromptRun = await this.createChildPromptRun(
          task,
          startTime,
          parentPromptRunId,
          executionOrder,
          omitRunLog,
          effectiveProvider,
        );
      }

      // Delegate the actual model call to the inherited base executeModel — the SINGLE source of truth
      // for credential resolution (full hierarchical chain, not just legacy env keys), driver/vendor
      // selection, ChatParams construction (temperature/topP/effort/stop/response-format/prefill),
      // media handling, and streaming. The coordinator only layers the per-task timeout on top;
      // cancellation is handled inside executeModel via the task's cancellation token.
      //
      // TIMEOUT: a caller-supplied `AIPromptParams.timeoutMS`, else the prompt's `TimeoutMS`, else a
      // runner-level DefaultPromptTimeoutMS, is the authoritative bound for a model call — the inherited
      // executeModel enforces it on the composed abort signal. The coordinator's `taskTimeoutMS` is
      // only a DEFAULT backstop for callers that request no timeout, so when a timeout IS requested
      // we use that value here too. Otherwise a caller asking for 120s would still be truncated at
      // the coordinator's 30s default — exactly the kind of divergence between the two paths we're
      // eliminating.
      const perTaskParams = this.buildPerTaskParams(params, task);
      if (childPromptRun) {
        this.AttachPromptRunForPrivacyAudit(perTaskParams, childPromptRun);
      }
      const effectiveTimeoutMS = this.getEffectiveTimeoutMS(task.prompt, perTaskParams) ?? timeoutMS;
      let taskTimer: ReturnType<typeof setTimeout> | undefined;
      const modelResult = (await Promise.race([
        this.executeModel(
          task.model,
          task.renderedPrompt,
          task.prompt,
          perTaskParams,
          task.vendorId ?? null,
          task.conversationMessages,
          task.templateMessageRole || 'system',
          task.cancellationToken,
          task.vendorDriverClass,
          task.vendorApiName,
        ),
        new Promise<never>((_, reject) => {
          taskTimer = setTimeout(() => reject(new Error('Task execution timeout')), effectiveTimeoutMS);
        }),
      ]).finally(() => clearTimeout(taskTimer))) as ChatResult;

      if (streamCbs?.OnComplete) {
        streamCbs.OnComplete(modelResult);
      }

      const endTime = new Date();
      const executionTimeMS = endTime.getTime() - startTime.getTime();

      // Update child prompt run with results (honoring blind-sample redaction, Finding 802)
      if (childPromptRun) {
        await this.updateChildPromptRun(childPromptRun, modelResult, endTime, executionTimeMS, omitRunLog,
          params.OmitResultAndMessagesInRunLog ? undefined : GetPIIAudit(modelResult));
      }

      return {
        task,
        success: modelResult.success,
        rawResult: modelResult.data?.choices?.[0]?.message?.content,
        executionTimeMS,
        tokensUsed: modelResult.data?.usage?.totalTokens,
        modelResult,
        startTime,
        endTime,
        promptRun: childPromptRun, // Include the child prompt run in the result
      };
    } catch (error) {
      const endTime = new Date();
      const executionTimeMS = endTime.getTime() - startTime.getTime();

      if (streamCbs?.OnError) {
        streamCbs.OnError(error);
      }

      const isCancelled = task.cancellationToken?.aborted === true || this.IsCallerCancellation(ErrorAnalyzer.analyzeError(error));

      // Update child prompt run with error if it exists (honoring blind-sample redaction, Finding 947)
      if (childPromptRun) {
        const omitRunLog = params.OmitResultAndMessagesInRunLog === true || !!ConfiguredPIIPolicy(params, task.prompt);
        childPromptRun.CompletedAt = endTime;
        childPromptRun.ExecutionTimeMS = executionTimeMS;
        childPromptRun.Success = false;
        childPromptRun.Status = isCancelled ? 'Cancelled' : 'Failed';
        if (isCancelled) {
          childPromptRun.Cancelled = true;
        }
        childPromptRun.ErrorMessage = omitRunLog ? AIPromptRunner.REDACTED_BLIND_LOG_MARKER : error.message;
        childPromptRun.Result = omitRunLog ? AIPromptRunner.REDACTED_BLIND_LOG_MARKER : `ERROR: ${error.message}`;
        await childPromptRun.Save();
      }

      // Return cancelled result instead of throwing if this was a cancellation
      if (isCancelled) {
        return {
          task,
          success: false,
          cancelled: true,
          errorMessage: error.message,
          executionTimeMS,
          startTime,
          endTime,
          promptRun: childPromptRun,
        };
      }

      throw new Error(`Task execution failed: ${error.message}`);
    }
  }

  /**
   * Aggregates individual task results into a comprehensive parallel execution result.
   *
   * @param taskResults - Array of all task execution results
   * @param startTime - Start time of the parallel execution
   * @param endTime - End time of the parallel execution
   * @returns ParallelExecutionResult - Aggregated results with metrics
   */
  private aggregateResults(taskResults: ExecutionTaskResult[], startTime: Date, endTime: Date): ParallelExecutionResult {
    const groupResults = new Map<number, ExecutionTaskResult[]>();
    const errors: string[] = [];
    let totalTokensUsed = 0;
    let successCount = 0;
    let cancelledCount = 0;

    // Group results and calculate metrics
    for (const result of taskResults) {
      const groupNumber = result.task.executionGroup;
      if (!groupResults.has(groupNumber)) {
        groupResults.set(groupNumber, []);
      }
      groupResults.get(groupNumber)!.push(result);

      if (result.success) {
        successCount++;
        totalTokensUsed += result.tokensUsed || 0;
      } else {
        if (result.cancelled) {
          cancelledCount++;
        }
        if (result.errorMessage) {
          errors.push(result.errorMessage);
        }
      }
    }

    return {
      success: successCount > 0,
      taskResults,
      groupResults,
      totalExecutionTimeMS: endTime.getTime() - startTime.getTime(),
      successCount,
      failureCount: taskResults.length - successCount - cancelledCount,
      cancelledCount,
      totalTokensUsed,
      errors,
      startTime,
      endTime,
    };
  }

  /**
   * Selects the first successful result from the array.
   *
   * @param results - Array of successful results to choose from
   * @returns ExecutionTaskResult - The first result in the array
   */
  private selectFirstResult(results: ExecutionTaskResult[]): ExecutionTaskResult {
    return results[0];
  }

  /**
   * Selects a random result from the array.
   *
   * @param results - Array of successful results to choose from
   * @returns ExecutionTaskResult - A randomly selected result
   */
  private selectRandomResult(results: ExecutionTaskResult[]): ExecutionTaskResult {
    const randomIndex = Math.floor(Math.random() * results.length);
    return results[randomIndex];
  }

  /**
   * Uses an AI prompt to select the best result from multiple options.
   *
   * @param results - Array of successful results to choose from
   * @param selectorPromptId - ID of the prompt to use for selection
   * @param parentPromptRunId - Optional parent prompt run ID for hierarchical logging
   * @returns Promise<ExecutionTaskResult> - The AI-selected best result with all results ranked
   */
  private async selectResultWithPrompt(
    results: ExecutionTaskResult[],
    selectorPromptId: string,
    parentPromptRunId?: string,
    _cancellationToken?: AbortSignal,
    contextUser?: UserInfo,
    executionScope?: AIPromptExecutionScope,
  ): Promise<ExecutionTaskResult> {
    try {
      const user = contextUser || results[0]?.task?.contextUser;
      // Astra R13-M3: prefer explicit request-scoped provider over runner-level _provider (never let default this._metadata shadow executionScope.provider).
      const effectiveProvider = executionScope?.provider ?? this._provider ?? undefined;
      if (IsSecondaryProviderRelativeToEngine(AIEngine.Instance, effectiveProvider)) {
        LogError(
          `ParallelExecutionCoordinator: refusing ResultSelector judge prompt '${selectorPromptId}' on secondary database provider to prevent unisolated global model/vendor dispatch; falling back to first arm result.`,
        );
        return results[0];
      }

      // Load the judge prompt from AIEngine
      await AIEngine.Instance.Config(false, user);
      const judgePrompt = AIEngine.Instance.Prompts.find((p) => UUIDsEqual(p.ID, selectorPromptId));

      if (!judgePrompt) {
        LogError(`Judge prompt with ID ${selectorPromptId} not found`);
        return results[0]; // Fallback to first result
      }

      // Prepare the data for the judge prompt
      const judgeData = this.formatResultsForJudge(results);

      // Create conversation messages for the judge
      const conversationMessages: ChatMessage[] = [
        {
          role: ChatMessageRole.system,
          content:
            'You are an expert AI judge tasked with ranking multiple AI responses to determine the best one. Analyze each response for quality, accuracy, completeness, and relevance to the original prompt.',
        },
        {
          role: ChatMessageRole.user,
          content: JSON.stringify(judgeData, null, 2),
        },
      ];

      const agentId = results[0]?.task?.AgentID;
      const judgeUserId = ResolvePromptRunUserID({ UserID: results[0]?.task?.UserID, ContextUser: user }) ?? undefined;

      // Execute the judge prompt
      const judgeRunner = new AIPromptRunner();
      const judgeStartTime = Date.now();

      const judgeResult = await judgeRunner.ExecutePrompt({
        ...executionScope,
        prompt: judgePrompt,
        data: judgeData,
        conversationMessages,
        contextUser: user,
        provider: effectiveProvider ?? this.Provider,
        parentPromptRunId,
        RunType: 'ResultSelector',
        ExecutionOrder: results.length,
        agentId,
        UserID: judgeUserId,
      });

      const judgeEndTime = Date.now();
      const judgeExecutionTimeMS = judgeEndTime - judgeStartTime;

      if (!judgeResult.success || !judgeResult.rawResult) {
        LogError(`Judge prompt execution failed: ${judgeResult.errorMessage}`);
        return results[0]; // Fallback to first result
      }

      // Parse the judge's decision
      const rankings = this.parseJudgeResult(judgeResult.rawResult);

      if (!rankings || rankings.length === 0) {
        LogError('Failed to parse judge rankings');
        return results[0]; // Fallback to first result
      }

      // Apply rankings to results
      this.applyRankingsToResults(results, rankings);

      // Store judge metadata for later use
      const bestCandidateId = rankings.find((r) => r.Rank === 1)?.CandidateID;
      const bestResultIndex = results.findIndex((r) => r.task.taskId === bestCandidateId);
      const bestResult = bestResultIndex >= 0 ? results[bestResultIndex] : results[0];

      // Update ResultSelector JudgeScore and JudgeID from rankings if present
      const topRanking = rankings.find((r) => r.Rank === 1) || rankings[0];
      if (judgeResult.promptRun) {
        // The judge runner finalizes its prompt run through a FIRE-AND-FORGET queued UPDATE
        // (AIPromptRunner.finalize -> _promptRunQueue.Update). BaseEntity.Save collapses into an
        // in-flight save (baseEntity.ts, `if (this._pendingSave$) return firstValueFrom(...)`), so
        // mutating and saving here while that UPDATE is in flight writes NOTHING — JudgeID and
        // JudgeScore are silently lost. Drain the queue first so this Save is a real write.
        await judgeRunner.WaitForPendingPromptRunSaves();
        judgeResult.promptRun.JudgeID = judgePrompt.ID;
        if (judgeResult.promptRun.JudgeScore == null && typeof topRanking?.Score === 'number') {
          judgeResult.promptRun.JudgeScore = topRanking.Score;
        }
        await judgeResult.promptRun.Save();
      }

      // Update child prompt runs with judge feedback & winner selection
      for (const result of results) {
        if (result.promptRun) {
          result.promptRun.JudgeID = judgePrompt.ID;
          const ranking = rankings.find((r) => r.CandidateID === result.task.taskId);
          if (ranking && typeof ranking.Score === 'number') {
            result.promptRun.JudgeScore = ranking.Score;
          }
          if (result.task.taskId === bestCandidateId) {
            result.promptRun.WasSelectedResult = true;
          }
          await result.promptRun.Save();
        }
      }

      // Add judge metadata to the best result
      bestResult.judgeMetadata = {
        judgePromptId: selectorPromptId,
        judgeExecutionTimeMS,
        judgeTokensUsed: judgeResult.tokensUsed,
      };

      LogStatus(`Judge selected candidate ${bestCandidateId} as the best result`);
      return bestResult;
    } catch (error) {
      LogError(`Error in AI judge selection: ${error.message}`);
      return results[0]; // Fallback to first result
    }
  }

  /**
   * Formats execution results for the judge prompt.
   *
   * @param results - Array of execution results to format
   * @returns Structured data for judge evaluation
   */
  private formatResultsForJudge(results: ExecutionTaskResult[]): Record<string, unknown> {
    return {
      originalPrompt: results[0]?.task.renderedPrompt || 'Original prompt not available',
      candidates: results.map((result) => ({
        candidateId: result.task.taskId,
        modelName: result.task.model.Name,
        vendorName: result.task.model.Vendor || 'Unknown',
        response: result.rawResult || '',
        executionTimeMS: result.executionTimeMS,
        tokensUsed: result.tokensUsed || 0,
      })),
      instructions: {
        task: 'Rank these AI responses from best to worst (1 = best)',
        format: "Return valid JSON with 'rankings' array containing objects with 'candidateId', 'rank', and 'rationale' fields",
        criteria: ['Quality', 'Accuracy', 'Completeness', 'Relevance', 'Clarity'],
      },
    };
  }

  /**
   * Parses the judge's result to extract rankings.
   *
   * @param judgeResult - Raw result from the judge prompt
   * @returns Array of ranking objects or null if parsing fails
   */
  private parseJudgeResult(judgeResult: string): JudgeRanking[] | null {
    try {
      // Try to extract JSON from the result (in case there's extra text)
      const jsonMatch = judgeResult.match(/\{[\s\S]*\}/);
      const jsonString = jsonMatch ? jsonMatch[0] : judgeResult;

      const parsed = JSON.parse(jsonString);

      if (parsed.rankings && Array.isArray(parsed.rankings)) {
        return parsed.rankings.map((ranking: Record<string, unknown>) => ({
          // The judge's JSON keys are the prompt's wire format (see `format` above); the typed
          // JudgeRanking is PascalCase like the rest of the public surface.
          CandidateID: String(ranking.candidateId),
          Rank: Number(ranking.rank),
          Rationale: (ranking.rationale as string) || 'No rationale provided',
          Score: typeof ranking.score === 'number' ? ranking.score : undefined,
        }));
      }

      LogError('Judge result does not contain valid rankings array');
      return null;
    } catch (error) {
      LogError(`Failed to parse judge result: ${error.message}`);
      return null;
    }
  }

  /**
   * Applies rankings to execution task results.
   *
   * @param results - Array of execution results to rank
   * @param rankings - Rankings from the judge
   */
  private applyRankingsToResults(results: ExecutionTaskResult[], rankings: JudgeRanking[]): void {
    for (const result of results) {
      const ranking = rankings.find((r) => r.CandidateID === result.task.taskId);
      if (ranking) {
        result.ranking = ranking.Rank;
        result.judgeRationale = ranking.Rationale;
      }
    }
  }

  /**
   * Selects the result that appears most frequently (consensus).
   *
   * @param results - Array of successful results to choose from
   * @returns ExecutionTaskResult - The most common result
   */
  private selectConsensusResult(results: ExecutionTaskResult[]): ExecutionTaskResult {
    // Group results by their content
    const resultGroups = new Map<string, ExecutionTaskResult[]>();

    for (const result of results) {
      const key = result.rawResult || '';
      if (!resultGroups.has(key)) {
        resultGroups.set(key, []);
      }
      resultGroups.get(key)!.push(result);
    }

    // Find the group with the most results
    let largestGroup: ExecutionTaskResult[] = [];
    for (const group of resultGroups.values()) {
      if (group.length > largestGroup.length) {
        largestGroup = group;
      }
    }

    // Return the first result from the largest group
    return largestGroup[0];
  }

  /**
   * Builds a per-task copy of the shared prompt params for delegation to the inherited executeModel.
   *
   * - Clones (preserving prototype) so concurrently-running tasks never mutate each other's params —
   *   fixing the old `Object.assign(params, task.modelParameters)` that mutated the SHARED object.
   * - Merges the task's per-model parameters into additionalParameters so executeModel's scalar-param
   *   resolution (temperature/topP/etc.) actually applies them (the old manual ChatParams path
   *   silently ignored them).
   * - Bridges the task's incremental streaming callback (OnContent) into params.onStreaming so the
   *   base's single streaming path drives it. (OnComplete/OnError are fired by executeSingleTask.)
   */
  private buildPerTaskParams(params: AIPromptParams, task: ExecutionTask): AIPromptParams {
    const perTaskParams: AIPromptParams = Object.assign(Object.create(Object.getPrototypeOf(params)), params);
    const effectiveProvider = this.resolveEffectiveProvider(params);
    if (effectiveProvider && !perTaskParams.provider) {
      perTaskParams.provider = effectiveProvider;
    }
    // A failover inside the task re-renders the prompt for its own tool-calling path through this copy.
    this.ShareNativeRerender(params, perTaskParams);

    if (task.modelParameters) {
      perTaskParams.additionalParameters = { ...(params.additionalParameters ?? {}), ...task.modelParameters };
    }

    const onContent = task.streamingConfig?.enabled ? task.streamingConfig.callbacks?.OnContent : undefined;
    if (onContent) {
      perTaskParams.onStreaming = (chunk) => onContent(chunk.content, chunk.isComplete);
    }

    return perTaskParams;
  }

  /**
   * Creates a child AIPromptRun entity for individual parallel execution tracking.
   *
   * @param task - The execution task
   * @param startTime - When the execution started
   * @param parentPromptRunId - ID of the parent prompt run
   * @param executionOrder - Execution order within the parallel group
   * @returns Promise<MJAIPromptRunEntityExtended> - The created child prompt run
   */
  private async createChildPromptRun(
    task: ExecutionTask,
    startTime: Date,
    parentPromptRunId: string,
    executionOrder?: number,
    omitResultAndMessagesInRunLog: boolean = false,
    provider?: IMetadataProvider,
  ): Promise<MJAIPromptRunEntityExtended> {
    try {
      // Written as the system user so the INSERT can read its row back under RLS (MJ#7634).
      // Astra R13-M3: honor explicit per-request provider before falling back to coordinator.Provider.
      const promptRun = await GetPromptRunLogEntityObject(provider ?? this._provider ?? this.Provider, task.contextUser);
      promptRun.NewRecord();

      promptRun.PromptID = task.prompt.ID;
      promptRun.ModelID = task.model.ID;
      if (task.AgentID) {
        promptRun.AgentID = task.AgentID;
      }
      promptRun.UserID = ResolvePromptRunUserID({ UserID: task.UserID, ContextUser: task.contextUser });
      promptRun.RunAt = startTime;
      promptRun.RunType = 'ParallelChild';
      promptRun.ParentID = parentPromptRunId;

      if (executionOrder !== undefined) {
        promptRun.ExecutionOrder = executionOrder;
      }

      // Set vendor ID from task if available (use task vendor ID which comes from vendor selection)
      if (task.vendorId) {
        promptRun.VendorID = task.vendorId;
      } else if (task.promptModel?.VendorID) {
        // Fallback to prompt model vendor if task vendor not set
        promptRun.VendorID = task.promptModel.VendorID;
      }

      // Set configuration ID from task if available
      if (task.configurationId) {
        promptRun.ConfigurationID = task.configurationId;
      }

      // Finding 802: redact child run input Messages on D41 blind samples.
      if (omitResultAndMessagesInRunLog) {
        promptRun.Messages = JSON.stringify({
          redacted: AIPromptRunner.REDACTED_BLIND_LOG_MARKER,
          taskId: task.taskId,
        });
      } else {
        const messagesData = {
          renderedPrompt: task.renderedPrompt,
          conversationMessages: task.conversationMessages,
          modelParameters: task.modelParameters,
          taskId: task.taskId,
        };
        promptRun.Messages = JSON.stringify(messagesData);
      }

      const saveResult = await promptRun.Save();
      if (!saveResult) {
        const error = `Failed to save child AIPromptRun: ${promptRun.LatestResult?.Message || 'Unknown error'}`;
        LogError(error);
        throw new Error(error);
      }
      return promptRun;
    } catch (error) {
      LogError(`Error creating child prompt run record: ${error.message}`);
      throw error;
    }
  }

  /**
   * Updates a child AIPromptRun entity with execution results.
   *
   * @param promptRun - The child prompt run entity to update
   * @param modelResult - The result from the AI model
   * @param endTime - When the execution completed
   * @param executionTimeMS - Total execution time in milliseconds
   */
  private async updateChildPromptRun(
    promptRun: MJAIPromptRunEntityExtended,
    modelResult: ChatResult,
    endTime: Date,
    executionTimeMS: number,
    omitResultAndMessagesInRunLog: boolean = false,
    audit?: ReturnType<typeof GetPIIAudit>,
  ): Promise<void> {
    try {
      promptRun.CompletedAt = endTime;
      promptRun.ExecutionTimeMS = executionTimeMS;
      promptRun.Success = modelResult.success;
      promptRun.Status = modelResult.success ? 'Completed' : 'Failed';
      // A task whose attempt re-rendered its prompt records what it actually sent (unless blind-redacted).
      if (!omitResultAndMessagesInRunLog) {
        const rerenderedMessages = this.RerenderedMessagesFor(modelResult);
        if (rerenderedMessages) {
          promptRun.Messages = rerenderedMessages;
        }
      }

      if (modelResult.success) {
        // Finding 802: redact child run Result on D41 blind samples.
        promptRun.Result = omitResultAndMessagesInRunLog
          ? AIPromptRunner.REDACTED_BLIND_LOG_MARKER
          : (modelResult.data?.choices?.[0]?.message?.content || '');

        // Extract token usage and cost if available
        if (modelResult.data?.usage) {
          promptRun.TokensUsed = modelResult.data.usage.totalTokens;
          promptRun.TokensPrompt = modelResult.data.usage.promptTokens;
          promptRun.TokensCompletion = modelResult.data.usage.completionTokens;
          promptRun.TokensCacheRead = modelResult.data.usage.cacheReadTokens ?? 0;
          promptRun.TokensCacheWrite = modelResult.data.usage.cacheWriteTokens ?? 0;
          promptRun.TokensThinking = modelResult.data.usage.thinkingTokens ?? null;
          promptRun.TokensThinkingRollup = promptRun.TokensThinking;
          if (modelResult.data.usage.cost !== undefined) {
            promptRun.Cost = modelResult.data.usage.cost;
          }
          if (modelResult.data.usage.costCurrency !== undefined) {
            promptRun.CostCurrency = modelResult.data.usage.costCurrency;
          }
        }
      } else {
        promptRun.ErrorMessage = omitResultAndMessagesInRunLog
          ? AIPromptRunner.REDACTED_BLIND_LOG_MARKER
          : modelResult.errorMessage;
        promptRun.Result = omitResultAndMessagesInRunLog
          ? AIPromptRunner.REDACTED_BLIND_LOG_MARKER
          : `ERROR: ${modelResult.errorMessage}`;
      }

      if (audit) {
        promptRun.Messages = audit.Messages;
        promptRun.Result = audit.Result;
      }
      const saveResult = await promptRun.Save();
      if (!saveResult) {
        LogError(`Failed to update child AIPromptRun with results: ${promptRun.LatestResult?.Message || 'Unknown error'}`);
      }
    } catch (error) {
      LogError(`Error updating child prompt run: ${error.message}`);
    }
  }



  /**
   * Creates a delay for the specified number of milliseconds.
   *
   * @param ms - Number of milliseconds to delay
   * @returns Promise<void> - Promise that resolves after the delay
   */
  private delay(ms: number): Promise<void> {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }
}
