/**
 * Unit tests for `AgentRunner.RunAgentInConversation` `persistProgressToDetail` option.
 *
 * When `persistProgressToDetail: false`, intermediate progress events still flow through
 * `params.onProgress` for ephemeral live streaming, but are NOT written to
 * `MJ: Conversation Details.Message`. A placeholder row created by the runner starts with an
 * empty message instead of `'⏳ Starting...'`, and only the final Complete/Error update saves.
 * Default (`undefined` / `true`) preserves existing progress-persistence behavior.
 *
 * No DB, no network — the provider is a fake and `RunAgent` is stubbed on the instance.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import type { ExecuteAgentParams, ExecuteAgentResult } from '@memberjunction/ai-core-plus';
import type { MJConversationDetailEntityExtended } from '@memberjunction/core-entities';

vi.mock('@memberjunction/core', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/core')>();
    return {
        ...actual,
        LogError: vi.fn(),
        RunView: class {
            async RunView() {
                return { Success: true, Results: [] };
            }
        },
        RunQuery: class {
            async RunQuery() {
                return { Success: true, Results: [] };
            }
        },
    };
});

vi.mock('@memberjunction/aiengine', () => ({
    AIEngine: { get Instance() { return { Config: vi.fn(async () => undefined), AgentTypes: [] }; } },
}));

import { AgentRunner } from '../AgentRunner';

const USER = { ID: 'user-1' } as unknown as UserInfo;

interface SavedSnapshot {
    Message: string;
    Status: string;
    Error: string | null;
    Marked: boolean;
}

class FakeDetail {
    public ID: string;
    public ConversationID = '';
    public BranchID: string | null = null;
    public ParentID: string | null = null;
    public Role = '';
    public Message = '';
    public Status = '';
    public Error: string | null = null;
    public AgentID: string | null = null;
    public HiddenToUser = true;
    public TestRunID: string | null = null;
    public UserID: string | null = null;
    public LatestResult = null;
    public Marked = false;
    public Saves: SavedSnapshot[] = [];
    public Load = vi.fn(async () => true);

    constructor(id: string) {
        this.ID = id;
    }

    public MarkServerAuthoredReply(): void {
        this.Marked = true;
    }

    public async Save(): Promise<boolean> {
        this.Saves.push({
            Message: this.Message,
            Status: this.Status,
            Error: this.Error,
            Marked: this.Marked,
        });
        return true;
    }

    public async EnsureSaveComplete(): Promise<void> {
        /* no concurrent saves in this fake */
    }
}

function makeProvider(details: FakeDetail[]): IMetadataProvider {
    const queue = [...details];
    return {
        GetEntityObject: vi.fn(async () => queue.shift()),
    } as unknown as IMetadataProvider;
}

function makeParams(onProgress?: ExecuteAgentParams['onProgress']): ExecuteAgentParams {
    return {
        agent: { ID: 'agent-1', Name: 'Comment Assistant' },
        conversationMessages: [],
        contextUser: USER,
        onProgress,
    } as unknown as ExecuteAgentParams;
}

function stubRunWithSteps(runner: AgentRunner, messages: string[], finalMessage = 'Final reply'): void {
    const stub = runner as unknown as { RunAgent(p: ExecuteAgentParams): Promise<ExecuteAgentResult> };
    vi.spyOn(stub, 'RunAgent').mockImplementation(async (p: ExecuteAgentParams) => {
        for (const msg of messages) {
            await p.onProgress?.({ step: 'prompt_execution', percentage: 50, message: msg } as never);
        }
        return { success: true, agentRun: { ID: 'run-1', Message: finalMessage } } as unknown as ExecuteAgentResult;
    });
}

describe('AgentRunner.RunAgentInConversation — persistProgressToDetail', () => {
    afterEach(() => vi.restoreAllMocks());

    it('streams intermediate onProgress callbacks with zero intermediate detail saves when persistProgressToDetail is false', async () => {
        const reply = new FakeDetail('reply-1');
        reply.MarkServerAuthoredReply();
        reply.ConversationID = 'conv-1';
        reply.ParentID = 'comment-1';
        reply.Status = 'In-Progress';

        const received: string[] = [];
        const onProgress = vi.fn(async (progress: { message: string }) => {
            received.push(progress.message);
        });

        const runner = new AgentRunner(makeProvider([]));
        stubRunWithSteps(runner, ['Step 1: Reading thread', 'Step 2: Drafting reply'], 'Done!');

        await runner.RunAgentInConversation(makeParams(onProgress), {
            agentResponseDetail: reply as unknown as MJConversationDetailEntityExtended,
            persistProgressToDetail: false,
        });

        expect(received).toEqual(['Step 1: Reading thread', 'Step 2: Drafting reply']);
        expect(onProgress).toHaveBeenCalledTimes(2);
        expect(reply.Saves).toEqual([
            { Message: 'Done!', Status: 'Complete', Error: null, Marked: true },
        ]);
    });

    it('creates a clean empty-message placeholder when persistProgressToDetail is false and saves only the final reply', async () => {
        const userDetail = new FakeDetail('user-1');
        const reply = new FakeDetail('reply-1');
        const received: string[] = [];
        const onProgress = vi.fn(async (progress: { message: string }) => {
            received.push(progress.message);
        });

        const runner = new AgentRunner(makeProvider([userDetail, reply]));
        stubRunWithSteps(runner, ['Analyzing document...'], 'Clean final answer');

        await runner.RunAgentInConversation(makeParams(onProgress), {
            conversationId: 'conv-1',
            userMessage: 'Please review',
            persistProgressToDetail: false,
        });

        expect(received).toEqual(['Analyzing document...']);
        expect(reply.Saves).toEqual([
            { Message: '', Status: 'In-Progress', Error: null, Marked: true },
            { Message: 'Clean final answer', Status: 'Complete', Error: null, Marked: true },
        ]);
    });

    it('still persists Error status cleanly when a run throws with persistProgressToDetail false', async () => {
        const reply = new FakeDetail('reply-1');
        reply.MarkServerAuthoredReply();
        reply.ConversationID = 'conv-1';
        reply.ParentID = 'comment-1';
        reply.Status = 'In-Progress';

        const received: string[] = [];
        const onProgress = vi.fn(async (progress: { message: string }) => {
            received.push(progress.message);
        });

        const runner = new AgentRunner(makeProvider([]));
        const stub = runner as unknown as { RunAgent(p: ExecuteAgentParams): Promise<ExecuteAgentResult> };
        vi.spyOn(stub, 'RunAgent').mockImplementation(async (p: ExecuteAgentParams) => {
            await p.onProgress?.({ step: 'prompt_execution', percentage: 30, message: 'Working...' } as never);
            throw new Error('Model unavailable');
        });

        await expect(
            runner.RunAgentInConversation(makeParams(onProgress), {
                agentResponseDetail: reply as unknown as MJConversationDetailEntityExtended,
                persistProgressToDetail: false,
            })
        ).rejects.toThrow('Model unavailable');

        expect(received).toEqual(['Working...']);
        expect(reply.Saves).toEqual([
            { Message: 'Model unavailable', Status: 'Error', Error: 'Model unavailable', Marked: true },
        ]);
    });

    it.each([undefined, true])(
        'preserves progress persistence when persistProgressToDetail is %s',
        async (flag) => {
            const userDetail = new FakeDetail('user-1');
            const reply = new FakeDetail('reply-1');
            const received: string[] = [];
            const onProgress = vi.fn(async (progress: { message: string }) => {
                received.push(progress.message);
            });

            const runner = new AgentRunner(makeProvider([userDetail, reply]));
            stubRunWithSteps(runner, ['Thinking...'], 'Final answer');

            await runner.RunAgentInConversation(makeParams(onProgress), {
                conversationId: 'conv-1',
                userMessage: 'Hello',
                ...(flag !== undefined ? { persistProgressToDetail: flag } : {}),
            });
            // Let coalesced background progress promise settle before inspecting Saves
            await Promise.resolve();

            expect(received).toEqual(['Thinking...']);
            expect(reply.Saves).toEqual([
                { Message: '⏳ Starting...', Status: 'In-Progress', Error: null, Marked: true },
                { Message: 'Thinking...', Status: 'In-Progress', Error: null, Marked: true },
                { Message: 'Final answer', Status: 'Complete', Error: null, Marked: true },
            ]);
        }
    );
});
