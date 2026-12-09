```ts
interface AgentTask {
    id: string;  // Simple agent-assigned identifier (e.g., "t1", "t2", "t3").
    title: string;  // Brief description of the work item.
    status: 'pending' | 'in_progress' | 'completed' | 'blocked';  // Current status of the task.
    notes?: string;  // Optional context, blockers, or results for this task.
}

type AgentTaskStatus = AgentTask['status'];

interface TaskListChanges {
    upsert?: AgentTask[];  // Add new tasks or update existing ones (matched by id).
    remove?: string[];  // Remove tasks by ID.
}

interface ScratchpadDataChanges {
    set?: Record<string, unknown>;  // Merge/set top-level keys in scratchpad data (adds new keys or overwrites existing keys by name).
    replace?: Record<string, unknown>;  // Replace the entire scratchpad data object. Applied before `set` and `remove` if combined.
    remove?: string[];  // Delete top-level keys from scratchpad data.
}

interface AgentScratchpad {
    notes?: string;  // Free-form text for reasoning notes, intermediate conclusions,
    taskList?: TaskListChanges;  // Structured task tracking with upsert/remove operations.
    data?: ScratchpadDataChanges;  // Structured key-value working data (`set`, `replace`, `remove`) for intermediate
}

interface ScratchpadSnapshot {
    notes: string;  // Current notes text, or empty string if no notes.
    tasks: AgentTask[];  // Current task list as a flat array.
    data?: Record<string, unknown>;  // Current structured key-value working data, omitted when empty.
}
```

The scratchpad is private working memory for loop agents — never shared with parent or sub-agents.
Use `notes` for concise prose reminders, `taskList` (sequential IDs t1, t2, ...) for task tracking, and `data` (`set`, `replace`, `remove`) for private structured working storage (intermediate arrays, IDs, accumulators) readable as `scratchpad.<key>` in ForEach/While/Decisions without polluting `payload`.
Notes have no hard character limit but the agent should keep them concise (injected every turn = token cost). Large `data` entries stay in memory while the prompt shows a compact summary.
Task list is capped at a configurable max (default 50). Completed tasks are auto-pruned when over limit.
