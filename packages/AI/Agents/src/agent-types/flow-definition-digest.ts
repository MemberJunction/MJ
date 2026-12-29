import { createHash } from 'node:crypto';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import type { TaskGraphSpec, TaskGraphSpecNode } from '@memberjunction/ai-core-plus';

/**
 * SHA-256 over the compiled design, independent of JSON object insertion order.
 * Arrays retain order because edge ranking and loop bodies are ordered. Runtime launch
 * identity, budget epoch and injected task payloads never enter a release pin.
 */
export function ComputeFlowDefinitionSha256(spec: TaskGraphSpec): string {
    const { templateRef, routineId, workflowBudget, tasks, finallyTasks, ...definition } = spec;
    const withoutInput = ({ inputPayload, ...node }: TaskGraphSpecNode) => node;
    const canonical = JSON.stringify({
        ...definition,
        tasks: tasks.map(withoutInput),
        finallyTasks: finallyTasks?.map(withoutInput),
        workflowBudget: workflowBudget && { MaxCostUsd: workflowBudget.MaxCostUsd, MaxWallClockMs: workflowBudget.MaxWallClockMs },
    }, (_key, value: object | string | number | boolean | null) => {
        if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
        return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0));
    });
    return createHash('sha256').update(canonical).digest('hex');
}

type ReleaseReference = NonNullable<TaskGraphSpec['templateRef']>;
export type FlowDefinitionResolver = (
    ref: ReleaseReference, provider: IMetadataProvider, user: UserInfo,
) => Promise<TaskGraphSpec | null>;

const resolvers = new Set<FlowDefinitionResolver>();

/**
 * Server bootstrap hook. Resolvers enforce caller access and release membership,
 * returning null only for releases outside their domain. No model-supplied graph is trusted.
 */
export function RegisterFlowDefinitionResolver(resolver: FlowDefinitionResolver): () => void {
    resolvers.add(resolver);
    return () => { resolvers.delete(resolver); };
}

export async function ResolvePinnedFlowDefinition(
    ref: ReleaseReference, provider: IMetadataProvider, user: UserInfo,
): Promise<TaskGraphSpec> {
    if (!ref.releaseId || !ref.flowAgentId || !/^[a-f0-9]{64}$/.test(ref.specSha256)) {
        throw new Error('Incomplete flow release reference.');
    }
    for (const resolve of resolvers) {
        const spec = await resolve({ ...ref }, provider, user);
        if (!spec) continue;
        const snapshot = structuredClone(spec);
        if (ComputeFlowDefinitionSha256(snapshot) !== ref.specSha256) throw new Error('Flow release digest mismatch.');
        return { ...snapshot, templateRef: { ...ref } };
    }
    throw new Error('Flow release unavailable to this user.');
}
