import { z } from 'zod';
import type { TaskGraphDispatcherConfig } from '@memberjunction/task-graph';

/**
 * The task-graph dispatcher's per-instance knobs (`taskGraphDispatcher` in mj.config.cjs). Unset, the
 * dispatcher's own defaults apply (`DEFAULT_DISPATCHER_CONFIG` in @memberjunction/task-graph). A host
 * whose durable steps include long ones raises `maxConcurrentTasks`, so short steps (hooks,
 * notifications) are not queued behind a few slow ones.
 */
export const TaskGraphDispatcherSchema = z.object({
  /** Steps this instance executes at once. */
  maxConcurrentTasks: z.coerce.number().int().positive().optional(),
  /** Seconds between dispatch passes. */
  pollIntervalSeconds: z.coerce.number().positive().optional(),
});

export type TaskGraphDispatcherSettings = z.infer<typeof TaskGraphDispatcherSchema>;

/** The dispatcher config keys the settings override; a key left unset is absent, so the default stands. Pure. */
export function DispatcherConfigOverrides(
  settings: TaskGraphDispatcherSettings,
): Partial<Pick<TaskGraphDispatcherConfig, 'MaxConcurrentTasks' | 'PollIntervalSeconds'>> {
  return {
    ...(settings.maxConcurrentTasks !== undefined ? { MaxConcurrentTasks: settings.maxConcurrentTasks } : {}),
    ...(settings.pollIntervalSeconds !== undefined ? { PollIntervalSeconds: settings.pollIntervalSeconds } : {}),
  };
}
