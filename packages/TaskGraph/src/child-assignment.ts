import type { TaskGraphSubmitContext } from './TaskGraphService';

type ChildIdentity = NonNullable<TaskGraphSubmitContext['ChildGraph']>;
// Only the dispatcher binds this object after reading the persisted lineage. Neither
// invocation data nor a deserialized child identity can supply an assignment run.
const verified = new WeakMap<ChildIdentity, string | undefined>();

export function BindChildAssignmentRun(child: ChildIdentity, runID: string | undefined): void {
    verified.set(child, runID);
}

export function AssignmentRun(context: TaskGraphSubmitContext): string | undefined {
    if (!context.ChildGraph) return context.AgentRunID ?? undefined;
    if (!verified.has(context.ChildGraph)) throw new Error('Child assignment lineage was not verified.');
    return verified.get(context.ChildGraph);
}
