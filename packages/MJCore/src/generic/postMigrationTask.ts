import { ClassRegistration, MJGlobal } from '@memberjunction/global';
import type { DatabaseProviderBase } from './databaseProviderBase';
import type { UserInfo } from './securityInfo';

/**
 * Triggers that invoke the ordered post-migration task pipeline.
 */
export type PostMigrationTrigger =
    | 'mj-migrate'
    | 'open-app-install'
    | 'open-app-upgrade'
    | 'open-app-remove'
    | 'sync-push'
    | 'server-startup'
    | 'manual';

/**
 * Optional registration metadata attached via `@RegisterClassEx(BasePostMigrationTask, { key, metadata })`.
 */
// case-violation-ok-legacy-back-compat: Published exported type contract — renaming breaks external consumers
export interface PostMigrationTaskMetadata {
    /** Execution order (ascending). Core MetadataOverride applier uses 100; Open Apps default to 200+. */
    readonly order?: number;
}

/**
 * Context passed to every {@link BasePostMigrationTask}.
 */
export interface PostMigrationTaskContext {
    /** Database provider bound to the target database for this run. */
    readonly Provider: DatabaseProviderBase;
    /** Privileged server/system principal executing the post-migration task. */
    readonly ContextUser: UserInfo;
    /** Lifecycle hook that triggered the post-migration run. */
    readonly Trigger: PostMigrationTrigger;
    /** Target database schema when triggered by a schema-scoped migration or Open App lifecycle. */
    readonly TargetSchema?: string;
    /** Open App name when triggered by an Open App install, upgrade, or removal. */
    readonly AppName?: string;
    /** Verbose output toggle. */
    readonly Verbose?: boolean;
    /** Optional progress logger. */
    readonly Log?: (message: string) => void;
    /** Optional warning logger. */
    readonly Warn?: (message: string) => void;
}

/**
 * Outcome returned by {@link BasePostMigrationTask.Execute}.
 */
export interface PostMigrationTaskExecutionOutcome {
    readonly Success: boolean;
    readonly Summary?: string;
    readonly MutatedEntityNames?: readonly string[];
    readonly ErrorMessage?: string;
}

/**
 * Per-task result recorded by {@link RunPostMigrationTasks}.
 */
export interface PostMigrationTaskResult {
    readonly TaskKey: string;
    readonly TaskName: string;
    readonly Order: number;
    readonly Ran: boolean;
    readonly Success: boolean;
    readonly Summary?: string;
    readonly MutatedEntityNames: string[];
    readonly ErrorMessage?: string;
}

/**
 * Aggregate result returned by {@link RunPostMigrationTasks}.
 */
export interface RunPostMigrationTasksResult {
    readonly Success: boolean;
    readonly Tasks: PostMigrationTaskResult[];
    readonly MutatedEntityNames: string[];
}

/** Default execution order when a registration omits `metadata.order`. */
export const DEFAULT_POST_MIGRATION_TASK_ORDER = 500;

/**
 * Abstract base class for ordered post-migration tasks discovered via `ClassFactory`.
 *
 * Register subclasses with:
 * ```ts
 * @RegisterClassEx(BasePostMigrationTask, { key: 'MyTaskKey', metadata: { order: 200 } })
 * export class MyPostMigrationTask extends BasePostMigrationTask { ... }
 * ```
 *
 * Multiple registrations sharing the same `key` resolve via `ClassFactory.GetRegistration`
 * (highest `priority`, last-registered on ties), matching MJ's class-factory override semantics.
 * Winning registrations execute sequentially in ascending `(metadata.order, key)` order.
 */
export abstract class BasePostMigrationTask {
    /** Human-readable name shown in CLI and server logs. */
    public abstract readonly Name: string;

    /**
     * Optional predicate allowing a task to skip execution for a given trigger or schema.
     * Defaults to `true`.
     */
    public ShouldRun(_context: PostMigrationTaskContext): boolean | Promise<boolean> {
        return true;
    }

    /** Executes the post-migration task. */
    public abstract Execute(context: PostMigrationTaskContext): Promise<PostMigrationTaskExecutionOutcome>;
}

interface ResolvedTaskRegistration {
    readonly Key: string;
    readonly Order: number;
    readonly Registration: ClassRegistration;
}

function readOrderFromMetadata(metadata: Record<string, unknown> | undefined): number {
    const raw = metadata?.order;
    if (typeof raw === 'number' && Number.isFinite(raw)) {
        return raw;
    }
    return DEFAULT_POST_MIGRATION_TASK_ORDER;
}

/**
 * Discovers all winning {@link BasePostMigrationTask} registrations from `ClassFactory`,
 * sorted deterministically in ascending `(metadata.order, key)` order.
 */
export function CollectPostMigrationTaskRegistrations(): ResolvedTaskRegistration[] {
    const factory = MJGlobal.Instance.ClassFactory;
    const all = factory.GetAllRegistrationsByMetadata(BasePostMigrationTask, () => true);
    if (all.length === 0) {
        return [];
    }

    const seenKeys = new Map<string, string>();
    for (const reg of all) {
        const rawKey = (reg.Key ?? '').trim();
        const normalized = rawKey.toLowerCase();
        if (!seenKeys.has(normalized)) {
            seenKeys.set(normalized, rawKey);
        }
    }

    const winners: ResolvedTaskRegistration[] = [];
    for (const rawKey of seenKeys.values()) {
        const winner = factory.GetRegistration(BasePostMigrationTask, rawKey || null);
        if (!winner) {
            continue;
        }
        winners.push({
            Key: (winner.Key ?? rawKey).trim() || winner.SubClass.name,
            Order: readOrderFromMetadata(winner.Metadata),
            Registration: winner,
        });
    }

    winners.sort((a, b) => {
        if (a.Order !== b.Order) {
            return a.Order - b.Order;
        }
        return a.Key.toLowerCase().localeCompare(b.Key.toLowerCase());
    });

    return winners;
}

/**
 * Runs all registered {@link BasePostMigrationTask} plugins sequentially in ascending
 * `(metadata.order, key)` order and aggregates their mutated entity names and outcomes.
 */
export async function RunPostMigrationTasks(context: PostMigrationTaskContext): Promise<RunPostMigrationTasksResult> {
    const resolved = CollectPostMigrationTaskRegistrations();
    const tasks: PostMigrationTaskResult[] = [];
    const mutatedSet = new Set<string>();
    let allSucceeded = true;

    for (const entry of resolved) {
        let taskInstance: BasePostMigrationTask;
        try {
            const Ctor = entry.Registration.SubClass as new () => BasePostMigrationTask;
            taskInstance = new Ctor();
        } catch (err) {
            const errorMessage = err instanceof Error ? err.message : String(err);
            allSucceeded = false;
            context.Warn?.(`[PostMigrationTask:${entry.Key}] Failed to instantiate task: ${errorMessage}`);
            tasks.push({
                TaskKey: entry.Key,
                TaskName: entry.Key,
                Order: entry.Order,
                Ran: false,
                Success: false,
                MutatedEntityNames: [],
                ErrorMessage: errorMessage,
            });
            continue;
        }

        const taskName = taskInstance.Name || entry.Key;
        try {
            const shouldRun = await taskInstance.ShouldRun(context);
            if (!shouldRun) {
                tasks.push({
                    TaskKey: entry.Key,
                    TaskName: taskName,
                    Order: entry.Order,
                    Ran: false,
                    Success: true,
                    MutatedEntityNames: [],
                });
                continue;
            }

            const outcome = await taskInstance.Execute(context);
            const mutated = Array.from(
                new Set((outcome.MutatedEntityNames ?? []).map((name) => name.trim()).filter((name) => name.length > 0)),
            );
            for (const entityName of mutated) {
                mutatedSet.add(entityName);
            }
            if (!outcome.Success) {
                allSucceeded = false;
                if (outcome.ErrorMessage) {
                    context.Warn?.(`[PostMigrationTask:${taskName}] ${outcome.ErrorMessage}`);
                }
            } else if (outcome.Summary) {
                context.Log?.(outcome.Summary);
            }
            tasks.push({
                TaskKey: entry.Key,
                TaskName: taskName,
                Order: entry.Order,
                Ran: true,
                Success: outcome.Success,
                Summary: outcome.Summary,
                MutatedEntityNames: mutated,
                ErrorMessage: outcome.ErrorMessage,
            });
        } catch (err) {
            const errorMessage = err instanceof Error ? err.message : String(err);
            allSucceeded = false;
            context.Warn?.(`[PostMigrationTask:${taskName}] Threw error: ${errorMessage}`);
            tasks.push({
                TaskKey: entry.Key,
                TaskName: taskName,
                Order: entry.Order,
                Ran: true,
                Success: false,
                MutatedEntityNames: [],
                ErrorMessage: errorMessage,
            });
        }
    }

    return {
        Success: allSucceeded,
        Tasks: tasks,
        MutatedEntityNames: Array.from(mutatedSet),
    };
}
