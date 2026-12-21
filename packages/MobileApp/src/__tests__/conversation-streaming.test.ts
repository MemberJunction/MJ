import { beforeEach, describe, expect, it, vi } from 'vitest';

const tailState = vi.hoisted(() => ({
    tailResult: {
        Success: true,
        Message: '',
        Events: [] as Array<{
            Seq: number;
            StepType: string;
            StepName: string;
            Status: string;
            Success?: boolean;
            ErrorMessage?: string;
            StartedAt: string;
        }>,
        LatestSeq: 0,
        IsInFlight: true,
        RunID: 'run-1',
        RunStatus: 'Running',
        DetailStatus: 'In-Progress',
    },
    forgottenIds: [] as string[],
}));

vi.mock('@memberjunction/conversations-runtime', () => ({
    ConversationsRuntime: {
        Instance: {
            Tail: {
                Tail: async () => tailState.tailResult,
                Forget: (id: string) => {
                    tailState.forgottenIds.push(id);
                },
            },
        },
    },
}));

import { ReconcileMessageWithTail } from '@/hooks/useConversationStreaming';

beforeEach(() => {
    tailState.forgottenIds = [];
    tailState.tailResult = {
        Success: true,
        Message: '',
        Events: [],
        LatestSeq: 0,
        IsInFlight: true,
        RunID: 'run-1',
        RunStatus: 'Running',
        DetailStatus: 'In-Progress',
    };
});

describe('ReconcileMessageWithTail (ConversationTail + ConversationLiveness)', () => {
    it('forwards latest step name and reconciles when a run is still in flight', async () => {
        tailState.tailResult.Events = [
            { Seq: 1, StepType: 'Prompt', StepName: 'Analyzing query', Status: 'Running', StartedAt: '2026-12-17T00:00:00Z' },
        ];
        tailState.tailResult.IsInFlight = true;

        const progress: string[] = [];
        const completions: unknown[] = [];
        let reconciled = 0;

        const res = await ReconcileMessageWithTail('detail-1', {
            OnProgress: (m) => progress.push(m),
            OnComplete: (e) => completions.push(e),
            OnReconcile: () => { reconciled += 1; },
        });

        expect(res.StillInFlight).toBe(true);
        expect(progress).toEqual(['Analyzing query']);
        expect(completions).toEqual([]);
        expect(reconciled).toBe(1);
        expect(tailState.forgottenIds).toEqual([]);
    });

    it('forgets cursor and emits completion when ConversationTail reports terminal success', async () => {
        tailState.tailResult.IsInFlight = false;
        tailState.tailResult.RunStatus = 'Completed';
        tailState.tailResult.DetailStatus = 'Complete';

        const completions: Array<{ conversationDetailId: string; agentRunId: string; success?: boolean }> = [];
        const res = await ReconcileMessageWithTail('detail-2', {
            OnComplete: (e) => completions.push(e),
        });

        expect(res.StillInFlight).toBe(false);
        expect(tailState.forgottenIds).toEqual(['detail-2']);
        expect(completions).toEqual([{ conversationDetailId: 'detail-2', agentRunId: 'run-1', success: true }]);
    });

    it('emits failure with errorMessage when ConversationTail reports terminal error', async () => {
        tailState.tailResult.IsInFlight = false;
        tailState.tailResult.RunStatus = 'Failed';
        tailState.tailResult.DetailStatus = 'Error';
        tailState.tailResult.Events = [
            {
                Seq: 2,
                StepType: 'Action',
                StepName: 'Run Query',
                Status: 'Failed',
                Success: false,
                ErrorMessage: 'Permission denied',
                StartedAt: '2026-12-17T00:00:00Z',
            },
        ];

        const completions: Array<{ success?: boolean; errorMessage?: string }> = [];
        const res = await ReconcileMessageWithTail('detail-3', {
            OnComplete: (e) => completions.push(e),
        });

        expect(res.StillInFlight).toBe(false);
        expect(completions).toEqual([
            {
                conversationDetailId: 'detail-3',
                agentRunId: 'run-1',
                success: false,
                errorMessage: 'Permission denied',
            },
        ]);
    });
});
