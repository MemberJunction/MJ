import { Injectable } from '@angular/core';
import { BehaviorSubject, Observable } from 'rxjs';
import { map } from 'rxjs/operators';
import { RunView, UserInfo, Metadata, IMetadataProvider, LogStatusEx } from '@memberjunction/core';
import { UUIDsEqual } from '@memberjunction/global';
import { MJAIAgentRunEntity } from '@memberjunction/core-entities';
import { ConversationEngine } from '@memberjunction/core-entities';

/**
 * Represents an active agent task that is currently running
 */
// case-violation-ok-legacy-back-compat: Legacy exported type contract (>14d) — renaming breaks consumers
export interface ActiveTask {
  id: string;
  agentName: string;
  agentId?: string; // The agent ID for looking up icon/metadata
  agentRunId?: string; // The AIAgentRun ID for finding task on completion
  status: string;
  relatedMessageId: string;
  conversationDetailId?: string;  // The ConversationDetail that tracks this task
  conversationId?: string; // The conversation this task belongs to
  conversationName?: string | null; // Display name of the conversation
  startTime: number;
}

/**
 * Service for tracking active agent tasks across the application.
 * Maintains a live list of running agents and their status.
 */
@Injectable({
  providedIn: 'root'
})
export class ActiveTasksService {
  private _tasks$ = new BehaviorSubject<Map<string, ActiveTask>>(new Map());
  private _conversationIdsWithTasks$ = new BehaviorSubject<Set<string>>(new Set());
  private engine = ConversationEngine.Instance;
  private _provider: IMetadataProvider | null = null;

  /**
   * Set the metadata provider this service should use. When unset, falls back to Metadata.Provider.
   */
  public set Provider(value: IMetadataProvider | null) {
      this._provider = value;
  }

  public get Provider(): IMetadataProvider {
      return this._provider ?? Metadata.Provider;
  }

  /**
   * Observable of all active tasks as an array
   */
  public readonly Tasks$: Observable<ActiveTask[]> = this._tasks$.pipe(
    map(taskMap => Array.from(taskMap.values()))
  );

  /** @deprecated Use {@link Tasks$}. */
  public get tasks$(): Observable<ActiveTask[]> {
    return this.Tasks$;
  }

  /**
   * Observable of the count of active tasks
   */
  public readonly TaskCount$: Observable<number> = this.Tasks$.pipe(
    map(tasks => tasks.length)
  );

  /** @deprecated Use {@link TaskCount$}. */
  public get taskCount$(): Observable<number> {
    return this.TaskCount$;
  }

  /**
   * Observable of conversation IDs that have 1+ active tasks
   * Use this for quick lookups in conversation lists
   */
  public readonly ConversationIdsWithTasks$: Observable<Set<string>> = this._conversationIdsWithTasks$.asObservable();

  /** @deprecated Use {@link ConversationIdsWithTasks$}. */
  public get conversationIdsWithTasks$(): Observable<Set<string>> {
    return this.ConversationIdsWithTasks$;
  }

  /**
   * Observable of tasks grouped by conversation ID
   * Returns Map<conversationId, ActiveTask[]>
   */
  public readonly TasksByConversationId$: Observable<Map<string, ActiveTask[]>> = this.Tasks$.pipe(
    map(tasks => {
      const grouped = new Map<string, ActiveTask[]>();
      for (const task of tasks) {
        if (task.conversationId) {
          const existing = grouped.get(task.conversationId) || [];
          existing.push(task);
          grouped.set(task.conversationId, existing);
        }
      }
      return grouped;
    })
  );

  /** @deprecated Use {@link TasksByConversationId$}. */
  public get tasksByConversationId$(): Observable<Map<string, ActiveTask[]>> {
    return this.TasksByConversationId$;
  }

  /**
   * Add a new active task
   * @param task Task details (without id and startTime)
   * @returns The generated task ID
   */
  Add(task: Omit<ActiveTask, 'id' | 'startTime'>): string {
    const id = `task-${Date.now()}-${Math.random().toString(36).substring(2, 9)}`;
    const fullTask = {
      ...task,
      id,
      startTime: Date.now()
    };
    const current = this._tasks$.value;
    current.set(id, fullTask);
    this._tasks$.next(new Map(current));

    // Update conversation IDs set
    if (fullTask.conversationId) {
      this.updateConversationIdsSet();
    }

    // verboseOnly: three lines per add()/remove() is a lot of console for "a Map changed size", but
    // it is genuinely useful when tracing task lifecycle, so it stays available rather than going.
    LogStatusEx({ message: `➕ Task added:`, additionalArgs: [{id, conversationId: fullTask.conversationId, agentName: fullTask.agentName}], verboseOnly: true });
    LogStatusEx({ message: `📊 Total tasks:`, additionalArgs: [this._tasks$.value.size], verboseOnly: true });
    LogStatusEx({ message: `🗂️ Conversation IDs with tasks:`, additionalArgs: [Array.from(this._conversationIdsWithTasks$.value)], verboseOnly: true });

    return id;
  }

  /** @deprecated Use {@link Add}. */
  add(task: Omit<ActiveTask, 'id' | 'startTime'>): string {
    return this.Add(task);
  }

  /**
   * Remove an active task
   * @param id The task ID to remove
   */
  Remove(id: string): void {
    const current = this._tasks$.value;
    const task = current.get(id);
    current.delete(id);
    this._tasks$.next(new Map(current));

    // Update conversation IDs set if this was the last task for a conversation
    if (task?.conversationId) {
      this.updateConversationIdsSet();
    }

    LogStatusEx({ message: `➖ Task removed:`, additionalArgs: [{id, conversationId: task?.conversationId, agentName: task?.agentName}], verboseOnly: true });
    LogStatusEx({ message: `📊 Total tasks remaining:`, additionalArgs: [this._tasks$.value.size], verboseOnly: true });
    LogStatusEx({ message: `🗂️ Conversation IDs with tasks:`, additionalArgs: [Array.from(this._conversationIdsWithTasks$.value)], verboseOnly: true });
  }

  /** @deprecated Use {@link Remove}. */
  remove(id: string): void {
    return this.Remove(id);
  }

  /**
   * Update the set of conversation IDs with active tasks
   * @private
   */
  private updateConversationIdsSet(): void {
    const conversationIds = new Set<string>();
    for (const task of this._tasks$.value.values()) {
      if (task.conversationId) {
        conversationIds.add(task.conversationId);
      }
    }
    this._conversationIdsWithTasks$.next(conversationIds);
  }

  /**
   * Update the status of an active task
   * @param id The task ID
   * @param status The new status text
   */
  UpdateStatus(id: string, status: string): void {
    const current = this._tasks$.value;
    const task = current.get(id);
    // Same-value updates are no-ops so high-frequency callers (e.g. the streamed
    // final-response render path, which fires per content delta) don't re-emit
    // the whole task map to every subscriber on each token.
    if (task && task.status !== status) {
      task.status = status;
      this._tasks$.next(new Map(current));
    }
  }

  /** @deprecated Use {@link UpdateStatus}. */
  updateStatus(id: string, status: string): void {
    return this.UpdateStatus(id, status);
  }

  /**
   * Get an active task by its conversation detail ID
   * @param conversationDetailId The conversation detail ID
   * @returns The task if found, undefined otherwise
   */
  GetByConversationDetailId(conversationDetailId: string): ActiveTask | undefined {
    const tasks = Array.from(this._tasks$.value.values());
    return tasks.find(task => task.conversationDetailId === conversationDetailId);
  }

  /** @deprecated Use {@link GetByConversationDetailId}. */
  getByConversationDetailId(conversationDetailId: string): ActiveTask | undefined {
    return this.GetByConversationDetailId(conversationDetailId);
  }

  /**
   * Update the status of a task by its conversation detail ID
   * @param conversationDetailId The conversation detail ID
   * @param status The new status text
   * @returns true if task was found and updated, false otherwise
   */
  UpdateStatusByConversationDetailId(conversationDetailId: string, status: string): boolean {
    const task = this.GetByConversationDetailId(conversationDetailId);
    if (task) {
      this.UpdateStatus(task.id, status);
      return true;
    }
    return false;
  }

  /** @deprecated Use {@link UpdateStatusByConversationDetailId}. */
  updateStatusByConversationDetailId(conversationDetailId: string, status: string): boolean {
    return this.UpdateStatusByConversationDetailId(conversationDetailId, status);
  }

  /**
   * Get an active task by its agent run ID
   * @param agentRunId The AIAgentRun ID
   * @returns The task if found, undefined otherwise
   */
  GetByAgentRunId(agentRunId: string): ActiveTask | undefined {
    const tasks = Array.from(this._tasks$.value.values());
    return tasks.find(task => task.agentRunId === agentRunId);
  }

  /** @deprecated Use {@link GetByAgentRunId}. */
  getByAgentRunId(agentRunId: string): ActiveTask | undefined {
    return this.GetByAgentRunId(agentRunId);
  }

  /**
   * Remove a task by its agent run ID
   * @param agentRunId The AIAgentRun ID
   * @returns true if task was found and removed, false otherwise
   */
  RemoveByAgentRunId(agentRunId: string): boolean {
    const task = this.GetByAgentRunId(agentRunId);
    if (task) {
      this.Remove(task.id);
      return true;
    }
    return false;
  }

  /** @deprecated Use {@link RemoveByAgentRunId}. */
  removeByAgentRunId(agentRunId: string): boolean {
    return this.RemoveByAgentRunId(agentRunId);
  }

  /**
   * True when at least one active task is currently tracked for `conversationId`
   * (case-insensitive UUID comparison).
   */
  public HasActiveTasksForConversation(conversationId: string | null | undefined): boolean {
    if (!conversationId) {
      return false;
    }
    for (const task of this._tasks$.value.values()) {
      if (UUIDsEqual(task.conversationId, conversationId)) {
        return true;
      }
    }
    return false;
  }

  /**
   * Clear all active tasks
   */
  Clear(): void {
    this._tasks$.next(new Map());
  }

  /** @deprecated Use {@link Clear}. */
  clear(): void {
    return this.Clear();
  }

  /**
   * Restore active tasks from database by querying running agent runs.
   * Call this on app initialization to restore state after browser refresh.
   * @param currentUser The current user to filter agent runs by
   */
  async RestoreFromDatabase(currentUser: UserInfo): Promise<void> {
    try {
      const rv = RunView.FromMetadataProvider(this.Provider);

      // Query for running agent runs owned by this user
      // Only restore parent agents (those with ConversationDetailID) - child agents don't have one
      // This matches normal behavior where we only track parent agents, not child agents
      const result = await rv.RunView<MJAIAgentRunEntity>({
        EntityName: 'MJ: AI Agent Runs',
        Fields: ["ID", "ConversationID", "AgentID", "Agent", "ConversationDetailID"], // narrow field scope to not pull back JSON blobs - much faster
        ExtraFilter: `Status='Running' AND UserID='${currentUser.ID}' AND ConversationDetailID IS NOT NULL`,
        ResultType: 'simple' // no need for entity-object here we aren't mutating
      }, currentUser);

      if (!result.Success || !result.Results || result.Results.length === 0) {
        // No running tasks or query failed - nothing to restore
        return;
      }

      // Get conversation names from cached ConversationEngine
      const conversationNames = new Map<string, string>();
      for (const agentRun of result.Results) {
        if (agentRun.ConversationID) {
          const conv = this.engine.GetConversation(agentRun.ConversationID);
          if (conv?.Name) {
            conversationNames.set(agentRun.ConversationID, conv.Name);
          }
        }
      }

      // Add each running agent to ActiveTasksService
      let restoredCount = 0;
      for (const agentRun of result.Results) {
        // Skip if already tracked (prevents duplicates)
        if (agentRun.ConversationDetailID &&
            this.GetByConversationDetailId(agentRun.ConversationDetailID)) {
          continue;
        }

        this.Add({
          agentName: agentRun.Agent || 'Unknown Agent',
          agentId: agentRun.AgentID,
          agentRunId: agentRun.ID, // For finding task on completion
          status: 'Reconnecting...',
          relatedMessageId: agentRun.ConversationDetailID || agentRun.ID,
          conversationDetailId: agentRun.ConversationDetailID || undefined,
          conversationId: agentRun.ConversationID || undefined,
          conversationName: agentRun.ConversationID
            ? conversationNames.get(agentRun.ConversationID) || null
            : null
        });
        restoredCount++;
      }

      if (restoredCount > 0) {
        console.log(`✅ Restored ${restoredCount} active task(s) from database`);
      }
    } catch (error) {
      console.error('Failed to restore active tasks from database:', error);
    }
  }

  /** @deprecated Use {@link RestoreFromDatabase}. */
  async restoreFromDatabase(currentUser: UserInfo): Promise<void> {
    return this.RestoreFromDatabase(currentUser);
  }
}
