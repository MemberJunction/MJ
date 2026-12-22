/**
 * The dispatcher's re-open of a notified Human step (`reconcileWaitingHumanTasks`) must not
 * overwrite a step its assignee completed after the dispatcher read it.
 *
 * In a workflow with no owning agent no request is ever raised, so the step stays marked notified
 * with no request behind it. Re-opening it there would save the row as read, putting a
 * just-completed step back to Pending and dropping its output.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { RunView, type IMetadataProvider, type RunViewParams, type UserInfo } from '@memberjunction/core';
import type { MJTaskEntity } from '@memberjunction/core-entities';
import { TaskGraphDispatcher } from '../TaskGraphDispatcher';
import type { TaskAgentRunner } from '../types';

const TEST_USER = { ID: '00000000-0000-0000-0000-000000000001', Name: 'Tester', IsActive: true } as UserInfo;
const NOTIFIED = '__human-notified__';

interface StoredRow { Status: string; ClaimedBy: string | null; OutputPayload: string | null }

/** The step as the dispatcher read it; `Save()` writes the whole snapshot over `stored`, like a full-row save. */
function readStep(stored: StoredRow): MJTaskEntity & { Save: ReturnType<typeof vi.fn> } {
    const snapshot = {
        ID: 'h-1',
        ParentID: 'graph-1',
        Name: 'Approve Release',
        StepType: 'Human',
        UserID: TEST_USER.ID,
        AgentID: null,
        Status: stored.Status,
        ClaimedBy: stored.ClaimedBy,
        OutputPayload: stored.OutputPayload,
        Save: vi.fn(async () => {
            stored.Status = snapshot.Status;
            stored.ClaimedBy = snapshot.ClaimedBy;
            stored.OutputPayload = snapshot.OutputPayload;
            return true;
        }),
    };
    return snapshot as unknown as MJTaskEntity & { Save: ReturnType<typeof vi.fn> };
}

async function reconcile(step: MJTaskEntity, workflowAgentID: string | null, beforeSave?: () => void): Promise<void> {
    // The waiting step comes back from the sweep's query; there is no open request and no answered one.
    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
        RunView: vi.fn(async (params: RunViewParams) => {
            if (params.EntityName !== 'MJ: Tasks') return { Success: true, Results: [] };
            beforeSave?.();
            return { Success: true, Results: [step] };
        }),
    } as unknown as RunView);
    const provider = {
        GetEntityObject: vi.fn(async () => {
            const workflow = { ID: 'graph-1', AgentID: workflowAgentID, AgentRunID: null, Load: vi.fn(async () => true) };
            return workflow;
        }),
    } as unknown as IMetadataProvider;
    const dispatcher = new TaskGraphDispatcher(
        { CreateProvider: async () => provider },
        { RunAgentForTask: vi.fn() } as unknown as TaskAgentRunner,
        TEST_USER,
        { InstanceID: 'test-reopen' },
    );
    await (dispatcher as unknown as {
        reconcileWaitingHumanTasks(p: IMetadataProvider, graphID: string): Promise<void>;
    }).reconcileWaitingHumanTasks(provider, 'graph-1');
}

afterEach(() => {
    vi.restoreAllMocks();
});

describe('TaskGraphDispatcher.reconcileWaitingHumanTasks', () => {
    it('keeps an assignee completion that lands after the dispatcher read the step, in a workflow with no agent', async () => {
        const stored: StoredRow = { Status: 'Pending', ClaimedBy: NOTIFIED, OutputPayload: null };
        const step = readStep(stored);

        await reconcile(step, null, () => {
            // The assignee saves the step as Complete after the dispatcher read it.
            stored.Status = 'Complete';
            stored.OutputPayload = '{"approved":true}';
        });

        expect(step.Save).not.toHaveBeenCalled();
        expect(stored).toEqual({ Status: 'Complete', ClaimedBy: NOTIFIED, OutputPayload: '{"approved":true}' });
    });

    it('does not rewrite a waiting step on every pass in a workflow with no agent', async () => {
        const stored: StoredRow = { Status: 'Pending', ClaimedBy: NOTIFIED, OutputPayload: null };
        const step = readStep(stored);

        await reconcile(step, null);

        expect(step.Save).not.toHaveBeenCalled();
        expect(stored.ClaimedBy).toBe(NOTIFIED);
    });

    it('still re-opens a step whose request was cancelled in a workflow with an agent, so it is asked again', async () => {
        const stored: StoredRow = { Status: 'Pending', ClaimedBy: NOTIFIED, OutputPayload: null };
        const step = readStep(stored);

        await reconcile(step, 'agent-owner-1');

        expect(step.Save).toHaveBeenCalledTimes(1);
        expect(stored.ClaimedBy).toBeNull();
    });
});
