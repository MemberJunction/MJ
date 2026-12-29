import { describe, it, expect, vi, afterEach } from 'vitest';
import { type IMetadataProvider, type UserInfo } from '@memberjunction/core';
import * as approvals from '@memberjunction/ai-core-plus';
import { AuthorizeHumanAssignments } from '../TaskGraphService';
import { SignalOutputTaint } from '../verified-human-review';
import { ParseStepConfiguration, PendingSignalOf } from '../waiting-steps';

const provider = {} as IMetadataProvider;
const owner = { ID: '3d2c472d-72da-40f6-b843-0d8bdf2b9c4a' } as UserInfo;
const target = '141458b3-36b7-4746-bd77-dad3f819940f';
const task = { ID: 'approve', ParentID: 'workflow', UserID: target, AgentRunID: 'run', StepType: 'Human' } as const;
const signal = { status: 'Complete', payload: { approved: true }, completedByUserID: target, receivedAt: new Date().toISOString() } as const;
const config = ParseStepConfiguration(JSON.stringify({
    human: { provider: 'test-review' }, runtime: { pendingSignal: signal, isInputTainted: true },
}));

describe('provider-backed human review', () => {
    afterEach(() => { vi.restoreAllMocks(); });

    it('requires host authorization for each requested assignment', async () => {
        const authority = { CanAssign: vi.fn().mockResolvedValue(false), VerifyDecision: vi.fn() };
        vi.spyOn(approvals, 'ResolveHumanReviewAuthority').mockReturnValue(authority);
        const graph = { workflowName: 'review', reasoning: 'review', tasks: [approvals.TaskNode.Human(
            { tempId: 'review', name: 'review', description: 'review', dependsOn: [] },
            { instructions: 'Approve', provider: 'test-review', assignToUserID: target },
        )] };
        const ctx = { EnvironmentID: 'env', Provider: provider, ContextUser: owner, AgentRunID: 'run' };
        expect(await AuthorizeHumanAssignments(graph, ctx)).toContain('review');
        authority.CanAssign.mockResolvedValue(true);
        expect(await AuthorizeHumanAssignments(graph, ctx)).toBeNull();
        expect(authority.CanAssign).toHaveBeenCalledWith(expect.objectContaining({ AssignedUserID: target, AgentRunID: 'run' }));
    });

    it('ignores forged verification flags, unverified actors and verifier failures', async () => {
        const forged = { ...signal, payload: { sanctionedApproverVerified: true } };
        expect(await SignalOutputTaint(task, config, forged, provider, owner)).toBe(true);
        const authority = { CanAssign: vi.fn(), VerifyDecision: vi.fn().mockRejectedValue(new Error('offline')) };
        vi.spyOn(approvals, 'ResolveHumanReviewAuthority').mockReturnValue(authority);
        expect(await SignalOutputTaint(task, config, signal, provider, owner)).toBe(true);
        authority.VerifyDecision.mockResolvedValue(true);
        expect(await SignalOutputTaint(task, config, { ...signal, completedByUserID: null }, provider, owner)).toBe(true);
        expect(await SignalOutputTaint({ ...task, StepType: 'External' }, config, signal, provider, owner)).toBe(true);
        expect(authority.VerifyDecision).toHaveBeenCalledTimes(1);
    });

    it('rechecks a buffered decision and binds the verified actor, task and payload', async () => {
        const authority = { CanAssign: vi.fn(), VerifyDecision: vi.fn().mockResolvedValue(true) };
        vi.spyOn(approvals, 'ResolveHumanReviewAuthority').mockReturnValue(authority);
        const buffered = PendingSignalOf(config)!;
        expect(await SignalOutputTaint(task, config, buffered, provider, owner)).toBe(false);
        expect(authority.VerifyDecision).toHaveBeenCalledWith(expect.objectContaining({
            StepID: task.ID, ParentTaskID: task.ParentID, CompletedByUserID: target, Payload: signal.payload,
        }));
        authority.VerifyDecision.mockResolvedValue(false);
        expect(await SignalOutputTaint(task, config, buffered, provider, owner)).toBe(true);
    });
});
