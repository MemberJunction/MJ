import { describe, expect, it } from 'vitest';
import type { TaskGraphSpec } from '@memberjunction/ai-core-plus';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import { ComputeFlowDefinitionSha256, RegisterFlowDefinitionResolver, ResolvePinnedFlowDefinition } from '../agent-types/flow-definition-digest';

describe('ComputeFlowDefinitionSha256', () => {
    it('pins task definitions independently of runtime inputs, object order and launch ID', () => {
        const spec: TaskGraphSpec = {
            workflowName: 'Work', workflowBudget: { MaxCostUsd: 3, StartedAtMs: 100 },
            tasks: [{ tempId: 'a', name: 'A', kind: 'Action', configuration: { actionName: 'Start' }, description: '', dependsOn: [] }],
        };
        const pin = ComputeFlowDefinitionSha256(spec);
        expect(pin).toMatch(/^[a-f0-9]{64}$/);
        expect(ComputeFlowDefinitionSha256({
            tasks: [{ ...spec.tasks[0], inputPayload: { job: 1 } }],
            workflowBudget: { StartedAtMs: 200, MaxCostUsd: 3 }, workflowName: 'Work', routineId: 'new',
        })).toBe(pin);
        expect(ComputeFlowDefinitionSha256({ ...spec, failurePolicy: 'CompensateCompleted' })).not.toBe(pin);
    });
});

it('resolves only an exact authorized release and fails closed after unregistering', async () => {
    const user = { ID: 'caller' } as UserInfo;
    const provider = {} as IMetadataProvider;
    const spec: TaskGraphSpec = { workflowName: 'Frozen', tasks: [] };
    const ref = { releaseId: 'release', flowAgentId: 'child', specSha256: ComputeFlowDefinitionSha256(spec) };
    const remove = RegisterFlowDefinitionResolver(async (_ref, db, actor) => db === provider && actor === user ? spec : null);
    try {
        const frozen = await ResolvePinnedFlowDefinition(ref, provider, user);
        expect(frozen.templateRef).toEqual(ref);
        await expect(ResolvePinnedFlowDefinition(ref, provider, { ID: 'other' } as UserInfo)).rejects.toThrow('unavailable');
        spec.workflowName = 'Edited';
        await expect(ResolvePinnedFlowDefinition(ref, provider, user)).rejects.toThrow('digest mismatch');
        expect(frozen.workflowName).toBe('Frozen');
    } finally {
        remove();
    }
    await expect(ResolvePinnedFlowDefinition(ref, provider, user)).rejects.toThrow('unavailable');
});
