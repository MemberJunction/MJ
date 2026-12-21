/**
 * @fileoverview In-memory scratchpad manager for loop agents.
 *
 * Manages the agent's private working memory (notes + task list) during a single run.
 * Follows the same pattern as PayloadManager — instantiated per agent run,
 * garbage collected when the run ends.
 *
 * @module @memberjunction/ai-agents
 * @author MemberJunction.com
 * @since 2.46.0
 */

import {
    AgentTask,
    AgentTaskStatus,
    AgentScratchpad,
    GetValueFromPath,
    NormalizeScratchpadDataPath,
    ResolveMappedOutput,
    ResolveScratchpadPathValue,
    type ScratchpadOutputMappingEntry,
    ScratchpadSnapshot,
} from '@memberjunction/ai-core-plus';
import { IsPlainObject } from '@memberjunction/global';
import { IsUnsafeObjectKey, StripUnsafeObjectKeys } from './unsafe-object-keys';

// Tuning: compact scratchpad working-data entry character budget so large arrays do not bloat every turn's prompt while keeping full in-memory data intact
const SCRATCHPAD_DATA_ENTRY_PREVIEW_CHARS = 1_500;
// Tuning: total character budget across all working-data entries injected into the turn prompt
const SCRATCHPAD_DATA_PROMPT_BUDGET_CHARS = 6_000;
// Concise single-line character cap when deriving a fallback task title from task notes
const MAX_FALLBACK_TASK_TITLE_CHARS = 80;

/**
 * Derives a concise single-line fallback task title from `notes` when a model creates a new
 * scratchpad task with `notes` but omits `title`. Returns an empty string when `notes` is blank.
 */
export function DeriveFallbackTaskTitle(notes: string): string {
    if (typeof notes !== 'string') return '';
    const firstLine = notes
        .split(/\r?\n/)
        .map((line) => line.trim())
        .find((line) => line.length > 0);
    if (!firstLine) return '';
    const compact = firstLine.replace(/\s+/g, ' ');
    if (compact.length <= MAX_FALLBACK_TASK_TITLE_CHARS) {
        return compact;
    }
    return `${compact.slice(0, MAX_FALLBACK_TASK_TITLE_CHARS - 1).trimEnd()}…`;
}

/** Task upsert input allowing `title` to be omitted on status-only updates or notes-backed new tasks. */
type AgentTaskUpsertInput = Omit<AgentTask, 'title'> & Partial<Pick<AgentTask, 'title'>>;

/** Safely deep-clones a scratchpad value and strips any prototype-pollution keys (`__proto__`, `constructor`, `prototype`). */
function cloneSafeDataValue<T>(value: T): T {
    let cloned: T;
    if (value === null || value === undefined || typeof value !== 'object') {
        return value;
    }
    if (typeof globalThis.structuredClone === 'function') {
        try {
            cloned = globalThis.structuredClone(value);
        } catch {
            const json = JSON.stringify(value);
            cloned = (json === undefined ? undefined : JSON.parse(json)) as T;
        }
    } else {
        const json = JSON.stringify(value);
        cloned = (json === undefined ? undefined : JSON.parse(json)) as T;
    }
    StripUnsafeObjectKeys(cloned);
    return cloned;
}

/** Ensures a scratchpad target path carries no forbidden prototype segment or trailing bracket marker on non-leaf segments. */
function parseSafeDataPathSegments(normalizedPath: string): string[] | null {
    const parts = normalizedPath.split('.');
    if (parts.length === 0) return null;
    for (const part of parts) {
        if (!part || IsUnsafeObjectKey(part)) {
            return null;
        }
    }
    return parts;
}

/** Builds a non-circular plain object view exposing `scratchpad.<key>` and aliasing `scratchpad.data.<key>` when `'data'` is not shadowed. */
export function BuildConditionScratchpadScope(data: Record<string, unknown>): Record<string, unknown> {
    const copy: Record<string, unknown> = { ...data };
    if (!Object.prototype.hasOwnProperty.call(copy, 'data')) {
        copy['data'] = { ...data };
    }
    return copy;
}

/**
 * Manages the agent's ephemeral scratchpad (notes + task list) during a single run.
 *
 * The scratchpad is:
 * - In-memory only — not persisted to DB (snapshots are stored in step InputData/OutputData)
 * - Ephemeral per run — starts empty, garbage collected when the run ends
 * - Private — never shared with parent or sub-agents
 *
 * @example
 * ```typescript
 * const manager = new ScratchpadManager();
 *
 * // Apply changes from LLM response
 * manager.applyScratchpadChanges({
 *     notes: "Found 3 data sources to analyze",
 *     taskList: {
 *         upsert: [
 *             { id: "t1", title: "Analyze sales data", status: "in_progress" },
 *             { id: "t2", title: "Analyze marketing data", status: "pending" }
 *         ]
 *     }
 * });
 *
 * // Get snapshot for step OutputData
 * const snapshot = manager.toJSON();
 *
 * // Get prompt-friendly representation
 * const promptText = manager.toPromptString();
 * ```
 */
export class ScratchpadManager {
    private _notes: string = '';
    private _tasks: AgentTask[] = [];
    private _data: Record<string, unknown> = {};

    // ─── Notes Management ─────────────────────────────────────────────

    /**
     * Replace the current notes content.
     */
    SetNotes(text: string): void {
        this._notes = text ?? '';
    }

    /**
     * Get the current notes content.
     */
    GetNotes(): string {
        return this._notes;
    }

    /**
     * Return individual non-empty note lines from the scratchpad notes.
     */
    GetNoteLines(): string[] {
        if (!this._notes) return [];
        return this._notes
            .split('\n')
            .map(l => l.trimEnd())
            .filter(l => l.trim().length > 0);
    }

    /**
     * Enforce a maximum number of note lines in the scratchpad by pruning the oldest
     * low-priority note lines first, then the oldest remaining lines if still over the limit.
     *
     * High-priority notes are lines marked with `[HIGH]`, `[IMPORTANT]`, `[PINNED]`,
     * `PRIORITY: HIGH`, `❗`, or `⚠️` (case-insensitive). All other non-empty lines are
     * treated as normal/low priority and are pruned oldest-first before any high-priority
     * notes are removed.
     *
     * @param maxNotes - Maximum number of note lines to retain (must be >= 0)
     * @returns Number of note lines pruned
     */
    PruneNotes(maxNotes: number): number {
        if (maxNotes < 0 || !this._notes) return 0;

        const lines = this.GetNoteLines();
        if (lines.length <= maxNotes) return 0;

        if (maxNotes === 0) {
            const prunedCount = lines.length;
            this._notes = '';
            return prunedCount;
        }

        const overCount = lines.length - maxNotes;
        const indicesToRemove = new Set<number>();

        // Pass 1: Prune oldest low-priority note lines first
        for (let i = 0; i < lines.length && indicesToRemove.size < overCount; i++) {
            if (!this.isHighPriorityNoteLine(lines[i])) {
                indicesToRemove.add(i);
            }
        }

        // Pass 2: If still over limit, prune oldest remaining lines
        for (let i = 0; i < lines.length && indicesToRemove.size < overCount; i++) {
            if (!indicesToRemove.has(i)) {
                indicesToRemove.add(i);
            }
        }

        const retained = lines.filter((_, idx) => !indicesToRemove.has(idx));
        this._notes = retained.join('\n');
        return indicesToRemove.size;
    }

    private isHighPriorityNoteLine(line: string): boolean {
        const lower = line.toLowerCase();
        return (
            lower.includes('[high]') ||
            lower.includes('[important]') ||
            lower.includes('[pinned]') ||
            lower.includes('priority: high') ||
            line.includes('❗') ||
            line.includes('⚠️')
        );
    }

    // ─── Task List Management ─────────────────────────────────────────

    /**
     * Add new tasks or update existing ones (matched by id).
     * When `title` is omitted on an existing task id, its original title (and existing notes if omitted)
     * are preserved. When `title` is omitted on a brand-new task that supplies non-empty `notes`, a concise
     * fallback title is derived from `notes`. Brand-new tasks missing both `title` and `notes` are skipped.
     */
    UpsertTasks(tasks: AgentTaskUpsertInput[]): void {
        if (!tasks || tasks.length === 0) return;

        for (const task of tasks) {
            if (!task || !task.id || !task.status) continue;

            const existingIndex = this._tasks.findIndex(t => t.id === task.id);
            const existing = existingIndex >= 0 ? this._tasks[existingIndex] : undefined;
            const resolvedTitle = this.resolveUpsertTaskTitle(task, existing);
            if (!resolvedTitle) continue;

            const nextTask = this.buildUpsertedTask(task, resolvedTitle, existing);
            if (existingIndex >= 0) {
                this._tasks[existingIndex] = nextTask;
            } else {
                this._tasks.push(nextTask);
            }
        }
    }

    private resolveUpsertTaskTitle(task: AgentTaskUpsertInput, existing: AgentTask | undefined): string | undefined {
        if (typeof task.title === 'string' && task.title.trim().length > 0) {
            return task.title;
        }
        if (existing) {
            return existing.title;
        }
        if (typeof task.notes === 'string' && task.notes.trim().length > 0) {
            return DeriveFallbackTaskTitle(task.notes);
        }
        return undefined;
    }

    private buildUpsertedTask(
        task: AgentTaskUpsertInput,
        title: string,
        existing: AgentTask | undefined
    ): AgentTask {
        const hasExplicitTitle = typeof task.title === 'string' && task.title.trim().length > 0;
        const notes = task.notes !== undefined
            ? task.notes
            : !hasExplicitTitle && existing?.notes !== undefined
                ? existing.notes
                : undefined;
        return {
            id: task.id,
            title,
            status: task.status,
            ...(notes !== undefined ? { notes } : {}),
        };
    }

    /**
     * Remove tasks by ID.
     */
    RemoveTasks(ids: string[]): void {
        if (!ids || ids.length === 0) return;
        const idSet = new Set(ids);
        this._tasks = this._tasks.filter(t => !idSet.has(t.id));
    }

    /**
     * Return the current task list.
     */
    GetTasks(): AgentTask[] {
        return [...this._tasks];
    }

    /**
     * Return tasks filtered by status.
     */
    GetTasksByStatus(status: AgentTaskStatus): AgentTask[] {
        return this._tasks.filter(t => t.status === status);
    }

    /**
     * Return counts per status.
     */
    GetTaskCounts(): Record<AgentTaskStatus, number> {
        const counts: Record<AgentTaskStatus, number> = {
            pending: 0,
            in_progress: 0,
            completed: 0,
            blocked: 0
        };
        for (const task of this._tasks) {
            if (counts[task.status] !== undefined) {
                counts[task.status]++;
            }
        }
        return counts;
    }

    // ─── Working Data Management ──────────────────────────────────────

    /**
     * Returns a defensive deep copy of the structured key-value working data.
     */
    GetData(): Record<string, unknown> {
        return cloneSafeDataValue({ ...this._data });
    }

    /**
     * Resolves a dotted/bracketed path (accepting `scratchpad.<path>`, `scratchpad.data.<path>`,
     * or bare `<path>`) from structured working data. Returns `undefined` if missing or unsafe.
     */
    GetDataValue(path: string): unknown {
        if (!path || typeof path !== 'string') return undefined;
        const resolved = ResolveScratchpadPathValue(this._data, path, GetValueFromPath);
        return resolved === undefined ? undefined : cloneSafeDataValue(resolved);
    }

    /**
     * Merges/sets top-level keys into structured working data.
     * Prototype-pollution keys and `undefined` values are skipped safely.
     */
    SetDataEntries(entries: Record<string, unknown>): void {
        if (!IsPlainObject(entries)) return;
        for (const [key, value] of Object.entries(entries)) {
            if (IsUnsafeObjectKey(key) || value === undefined) continue;
            this._data[key] = cloneSafeDataValue(value);
        }
    }

    /**
     * Replaces the entire structured working data object.
     */
    ReplaceData(data: Record<string, unknown>): void {
        if (!IsPlainObject(data)) return;
        const next: Record<string, unknown> = {};
        for (const [key, value] of Object.entries(data)) {
            if (IsUnsafeObjectKey(key) || value === undefined) continue;
            next[key] = cloneSafeDataValue(value);
        }
        this._data = next;
    }

    /**
     * Removes specified top-level keys from structured working data.
     */
    RemoveDataKeys(keys: string[]): void {
        if (!Array.isArray(keys) || keys.length === 0) return;
        for (const key of keys) {
            if (typeof key !== 'string' || IsUnsafeObjectKey(key)) continue;
            delete this._data[key];
        }
    }

    /**
     * Sets a value at a dotted path in structured working data (`scratchpad.foo.bar` or `foo.bar`),
     * creating intermediate plain objects as needed. Ignores prototype-unsafe paths.
     */
    SetDataValueAtPath(path: string, value: unknown): void {
        if (!path || typeof path !== 'string' || value === undefined) return;
        const normalized = NormalizeScratchpadDataPath(path, this._data);
        if (!normalized) {
            if (IsPlainObject(value)) {
                this.ReplaceData(value);
            }
            return;
        }
        const segments = parseSafeDataPathSegments(normalized);
        if (!segments) return;

        let current: Record<string, unknown> = this._data;
        for (let i = 0; i < segments.length - 1; i++) {
            const seg = segments[i];
            if (!Object.prototype.hasOwnProperty.call(current, seg) || !IsPlainObject(current[seg])) {
                current[seg] = {};
            }
            current = current[seg] as Record<string, unknown>;
        }
        current[segments[segments.length - 1]] = cloneSafeDataValue(value);
    }

    /**
     * Appends a value to an array at the given dotted path (`scratchpad.items` or `scratchpad.items[]`),
     * auto-initializing an empty array when the target key does not yet exist.
     * Throws when an existing value at the target is not an array.
     */
    AppendDataValueAtPath(path: string, value: unknown): void {
        if (!path || typeof path !== 'string') return;
        const cleanRaw = path.trim().endsWith('[]') ? path.trim().slice(0, -2) : path.trim();
        const normalized = NormalizeScratchpadDataPath(cleanRaw, this._data);
        if (!normalized) return;
        const segments = parseSafeDataPathSegments(normalized);
        if (!segments) return;

        let current: Record<string, unknown> = this._data;
        for (let i = 0; i < segments.length - 1; i++) {
            const seg = segments[i];
            if (!Object.prototype.hasOwnProperty.call(current, seg) || !IsPlainObject(current[seg])) {
                current[seg] = {};
            }
            current = current[seg] as Record<string, unknown>;
        }
        const leafKey = segments[segments.length - 1];
        if (!Object.prototype.hasOwnProperty.call(current, leafKey)) {
            current[leafKey] = [];
        }
        if (!Array.isArray(current[leafKey])) {
            throw new Error(
                `Cannot append to scratchpad key '${leafKey}': it is not a list. ` +
                `Use '${leafKey}' without [] to replace its value instead.`
            );
        }
        (current[leafKey] as unknown[]).push(cloneSafeDataValue(value));
    }

    /**
     * Applies resolved scratchpad `outputMapping` entries from a loop iteration step onto this scratchpad.
     */
    ApplyOutputMappingEntries(output: Record<string, unknown>, entries: readonly ScratchpadOutputMappingEntry[]): void {
        for (const entry of entries) {
            const value = ResolveMappedOutput(output, entry.OutputParam);
            if (value === undefined) continue;
            if (entry.IsAppend) {
                this.AppendDataValueAtPath(entry.TargetPath, value);
            } else {
                this.SetDataValueAtPath(entry.TargetPath, value);
            }
        }
    }

    /**
     * Returns an independent deep clone of this scratchpad (useful for isolated parallel loop iterations).
     */
    Clone(): ScratchpadManager {
        const copy = new ScratchpadManager();
        copy._notes = this._notes;
        copy._tasks = this._tasks.map(t => ({ ...t }));
        copy._data = this.GetData();
        return copy;
    }

    // ─── Composite Operations ─────────────────────────────────────────

    /**
     * Apply a scratchpad change from the LLM response.
     * Handles notes, task list, and structured working data changes in one call.
     */
    ApplyScratchpadChanges(scratchpad: AgentScratchpad): void {
        if (!scratchpad) return;

        if (scratchpad.notes !== undefined) {
            this.SetNotes(scratchpad.notes);
        }

        if (scratchpad.taskList) {
            if (scratchpad.taskList.remove && scratchpad.taskList.remove.length > 0) {
                this.RemoveTasks(scratchpad.taskList.remove);
            }
            if (scratchpad.taskList.upsert && scratchpad.taskList.upsert.length > 0) {
                this.UpsertTasks(scratchpad.taskList.upsert);
            }
        }

        if (scratchpad.data) {
            const { replace, set, remove } = scratchpad.data;
            if (IsPlainObject(scratchpad.data)) {
                if (replace !== undefined) {
                    this.ReplaceData(replace);
                }
                if (set !== undefined) {
                    this.SetDataEntries(set);
                }
                if (remove && remove.length > 0) {
                    this.RemoveDataKeys(remove);
                }
            }
        }
    }

    /**
     * Enforce the maximum task limit by pruning completed tasks (oldest first).
     * Returns the number of tasks pruned.
     */
    EnforceTaskLimit(maxTasks: number): number {
        if (maxTasks <= 0 || this._tasks.length <= maxTasks) return 0;

        const overCount = this._tasks.length - maxTasks;

        // Find completed tasks in order (oldest = earliest in array)
        const completedIndices: number[] = [];
        for (let i = 0; i < this._tasks.length && completedIndices.length < overCount; i++) {
            if (this._tasks[i].status === 'completed') {
                completedIndices.push(i);
            }
        }

        // Remove completed tasks (reverse order to preserve indices)
        for (let i = completedIndices.length - 1; i >= 0; i--) {
            this._tasks.splice(completedIndices[i], 1);
        }

        return completedIndices.length;
    }

    // ─── Serialization ────────────────────────────────────────────────

    /**
     * Returns a plain object snapshot for persisting in step InputData/OutputData.
     */
    ToJSON(): ScratchpadSnapshot {
        const hasData = Object.keys(this._data).length > 0;
        return {
            notes: this._notes,
            tasks: this._tasks.map(t => ({ ...t })),
            ...(hasData ? { data: this.GetData() } : {})
        };
    }

    /**
     * Generates a compact markdown representation for prompt injection.
     * More token-efficient than raw JSON dump.
     */
    ToPromptString(): string {
        const parts: string[] = [];

        // Notes section
        if (this._notes) {
            parts.push(this._notes);
        } else {
            parts.push('_(no notes yet)_');
        }

        // Task list section
        if (this._tasks.length > 0) {
            const taskLines = this._tasks.map(t => {
                const statusIcon = this.getStatusIcon(t.status);
                const noteSuffix = t.notes ? ` — ${t.notes}` : '';
                return `- ${statusIcon} **${t.id}**: ${t.title}${noteSuffix}`;
            });
            parts.push('\n### Task List\n' + taskLines.join('\n'));
        } else {
            parts.push('\n### Task List\n_(no tasks yet)_');
        }

        // Working data section (rendered only when populated so empty state matches existing snapshots byte-for-byte)
        const dataKeys = Object.keys(this._data);
        if (dataKeys.length > 0) {
            parts.push('\n### Working Data\n' + this.formatWorkingDataForPrompt(dataKeys));
        }

        return parts.join('\n');
    }

    /**
     * Returns a compact one-line summary of task progress.
     * E.g., "3 of 7 tasks complete, 1 blocked"
     */
    GetTaskSummary(): string {
        if (this._tasks.length === 0) return 'No tasks';

        const counts = this.GetTaskCounts();
        const total = this._tasks.length;
        const parts: string[] = [];

        parts.push(`${counts.completed} of ${total} tasks complete`);
        if (counts.in_progress > 0) parts.push(`${counts.in_progress} in progress`);
        if (counts.blocked > 0) parts.push(`${counts.blocked} blocked`);

        return parts.join(', ');
    }

    /**
     * Returns true if the scratchpad has any content (notes, tasks, or structured working data).
     */
    HasContent(): boolean {
        return this._notes.length > 0 || this._tasks.length > 0 || Object.keys(this._data).length > 0;
    }

    /**
     * Reset the scratchpad to empty state.
     */
    Clear(): void {
        this._notes = '';
        this._tasks = [];
        this._data = {};
    }

    /**
     * Alias for {@link Clear} that resets all scratchpad notes, tasks, and working data.
     */
    Reset(): void {
        this.Clear();
    }

    // ─── Private Helpers ──────────────────────────────────────────────

    private formatWorkingDataForPrompt(keys: string[]): string {
        const lines: string[] = [];
        let remainingBudget = SCRATCHPAD_DATA_PROMPT_BUDGET_CHARS;

        for (let i = 0; i < keys.length; i++) {
            const key = keys[i];
            if (remainingBudget <= 0) {
                const remainingCount = keys.length - i;
                lines.push(`- … (${remainingCount} more key${remainingCount === 1 ? '' : 's'} omitted from prompt view; full values remain in scratchpad)`);
                break;
            }
            const val = this._data[key];
            const entryCap = Math.min(SCRATCHPAD_DATA_ENTRY_PREVIEW_CHARS, remainingBudget);
            const summary = this.formatSingleDataValue(key, val, entryCap);
            lines.push(`- \`${key}\`: ${summary}`);
            remainingBudget -= summary.length;
        }
        return lines.join('\n');
    }

    private formatSingleDataValue(key: string, value: unknown, maxChars: number): string {
        let serialized: string;
        try {
            serialized = JSON.stringify(value);
        } catch {
            serialized = String(value);
        }
        if (serialized === undefined) {
            serialized = 'undefined';
        }
        if (serialized.length <= maxChars) {
            return `\`${serialized}\``;
        }
        const shapeTag = Array.isArray(value)
            ? `Array(${value.length})`
            : IsPlainObject(value)
                ? `Object(${Object.keys(value).length} keys)`
                : `${typeof value}(${serialized.length} chars)`;
        const preview = serialized.slice(0, Math.max(0, maxChars));
        return `\`${preview}…\` _(${shapeTag}, ${serialized.length.toLocaleString()} chars — truncated for prompt; full value in \`scratchpad.${key}\`)_`;
    }

    private getStatusIcon(status: AgentTaskStatus): string {
        switch (status) {
            case 'pending': return '⬜';
            case 'in_progress': return '🔵';
            case 'completed': return '✅';
            case 'blocked': return '🟠';
            default: return '⬜';
        }
    }
}
