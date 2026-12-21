import { randomUUID } from 'node:crypto';
import { describe, it, expect, vi, afterEach } from 'vitest';
import { RunView, type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import type { MJTaskEntity } from '@memberjunction/core-entities';
import * as approvals from '@memberjunction/ai-core-plus';
import { AuthorizeHumanAssignments, TaskGraphService } from '../TaskGraphService';
import { BindChildAssignmentRun } from '../child-assignment';
import { ChildFlowRootID, ResolveChildAssignmentRun } from '../child-flow';

function fixture() {
    const User = { ID: randomUUID() } as UserInfo;
    const Provider = {} as IMetadataProvider;
    const run = randomUUID();
    const common = { EnvironmentID: randomUUID(), TypeID: randomUUID() };
    const root = { ...common, ID: randomUUID(), AgentRunID: run,
        InputPayload: JSON.stringify({ submittedByUserID: User.ID, submittedByAgentRunID: run }) } as MJTaskEntity;
    const caller = { ...common, ID: randomUUID(), ParentID: root.ID, AgentID: randomUUID() } as MJTaskEntity;
    const parent = { ...common, ID: ChildFlowRootID(caller.ID, 3), CorrelationKey: `child:${caller.ID}:3`,
        InputPayload: JSON.stringify({ submittedByUserID: User.ID, templateRef: { flowAgentId: caller.AgentID } }) } as MJTaskEntity;
    const Step = { ...common, ID: randomUUID(), ParentID: parent.ID, AgentID: randomUUID() } as MJTaskEntity;
    const rows = [root, caller, parent, Step];
    const view = new RunView();
    vi.spyOn(view, 'RunView').mockImplementation(async ({ ExtraFilter }) => ({
        Success: true, Results: rows.filter(row => ExtraFilter === `ID='${row.ID}'`), RowCount: 1, TotalRowCount: 1, ExecutionTime: 1,
    }));
    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue(view);
    const request = { User, RuntimeUser: User, Provider, Reference: { flowAgentId: Step.AgentID! }, Step, Iteration: 1, Input: { AgentRunID: randomUUID() } };
    const context = { Provider, ContextUser: User, EnvironmentID: common.EnvironmentID,
        ChildGraph: { RootID: ChildFlowRootID(Step.ID, 1), StepID: Step.ID, Iteration: 1 } };
    return { request, context, parent, run, root, caller };
}

describe('child Human assignments', () => {
    afterEach(() => { vi.restoreAllMocks(); });
    it('recovers the submitting run from persisted ancestry without assigning it to the child', async () => {
        const { request, context, parent, run } = fixture();
        const graph = { workflowName: 'review', reasoning: 'review', tasks: [approvals.TaskNode.Human(
            { tempId: 'review', name: 'review', description: 'review', dependsOn: [] },
            { instructions: 'Approve', provider: 'test-review', assignToUserID: randomUUID() },
        )] };
        const authority = { CanAssign: vi.fn().mockResolvedValue(true), VerifyDecision: vi.fn() };
        vi.spyOn(approvals, 'ResolveHumanReviewAuthority').mockReturnValue(authority);
        BindChildAssignmentRun(context.ChildGraph, await ResolveChildAssignmentRun(request, parent));
        // Deliberately leave the test Human provider unregistered. Submit reaches
        // the next validation stage without writing any tasks.
        const result = await new TaskGraphService().Submit(graph, { ...context });
        expect(result.ErrorMessage).toContain('test-review');
        expect(authority.CanAssign).toHaveBeenCalledWith(expect.objectContaining({ AgentRunID: run }));
        expect(context).not.toHaveProperty('AgentRunID');
        expect(await AuthorizeHumanAssignments(graph, { ...context, AgentRunID: run, ChildGraph: { ...context.ChildGraph } })).toContain('verify');
        expect(authority.CanAssign).toHaveBeenCalledTimes(1);
    });
    it('does not invent a run for a legacy user-submitted workflow', async () => {
        const { request, parent, root } = fixture();
        root.AgentRunID = null;
        root.InputPayload = JSON.stringify({ submittedByUserID: request.User.ID });
        expect(await ResolveChildAssignmentRun(request, parent)).toBeUndefined();
    });
    it.each(['user', 'run', 'step', 'correlation', 'environment', 'invalidID'])('refuses a mismatched %s', async field => {
        const { request, parent, root, caller } = fixture();
        if (field === 'environment') caller.EnvironmentID = randomUUID();
        if (field === 'invalidID') request.Step.ID = 'invalid';
        if (field === 'user') root.InputPayload = JSON.stringify({ submittedByUserID: randomUUID(), submittedByAgentRunID: root.AgentRunID });
        if (field === 'run') root.AgentRunID = randomUUID();
        if (field === 'step') caller.AgentID = randomUUID();
        if (field === 'correlation') parent.CorrelationKey = `child:${caller.ID}:2`;
        await expect(ResolveChildAssignmentRun(request, parent)).rejects.toThrow('lineage');
    });
});
