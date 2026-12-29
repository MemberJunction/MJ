/**
 * Conversation details left behind by a finished run must be closed (MJ #4222).
 *
 * `AgentRunner` closes the detail as the last step of a run, so a process that dies mid-run never
 * gets there. The agent-run watchdog repairs the RUN but nothing repaired the detail — and the
 * detail is the row the chat renders from. Observed directly: run B3E67FE3 force-failed by the
 * watchdog while its detail stayed `In-Progress`, spinning for anyone who opened it.
 *
 * The properties that keep this safe to run unattended are pinned here: it never closes a message
 * whose work is still going, and it never races the normal completion path.
 */
import 'reflect-metadata';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { RunViewParams, UserInfo } from '@memberjunction/core';

const { mockRunView } = vi.hoisted(() => ({ mockRunView: vi.fn() }));

const { mockGetEntityObject, writableStore } = vi.hoisted(() => ({
    mockGetEntityObject: vi.fn(),
    writableStore: { last: null as Record<string, unknown> | null },
}));

// The real UUID helpers: the reconciler indexes users with IndexByUUID, so a stub that only
// provides UUIDsEqual would make the owner lookup throw (and the pass silently do nothing).
vi.mock('@memberjunction/global', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@memberjunction/global')>()),
}));

vi.mock('@memberjunction/sqlserver-dataprovider', () => ({
    UserCache: { Instance: { Users: [{ ID: 'OWNER-1', Email: 'owner@example.com' }] } },
}));

vi.mock('@memberjunction/core', () => {
    class MockRunView {
        public static FromMetadataProvider(): MockRunView {
            return new MockRunView();
        }
        public async RunView(...args: unknown[]): Promise<unknown> {
            return mockRunView(...args);
        }
    }
    return { LogError: vi.fn(), LogStatus: vi.fn(), RunView: MockRunView };
});

import { ReconcileOrphanedConversationDetails, ORPHAN_DETAIL_GRACE_MS } from '../generic/OrphanedConversationDetailReconciler.js';

const USER = { ID: 'U1' } as unknown as UserInfo;
const CONVERSATION_ID = 'C1';

/**
 * Provider stub: hands back the entity the reconciler actually writes through, and quotes names the
 * way the SQL Server provider does.
 */
const PROVIDER = {
    GetEntityObject: mockGetEntityObject,
    EntityByName: (name: string) =>
        name === 'MJ: AI Agent Runs' ? { SchemaName: '__mj', BaseView: 'vwAIAgentRuns' } : undefined,
    QuoteIdentifier: (name: string) => `[${name}]`,
    QuoteSchemaAndView: (schema: string, view: string) => `[${schema}].[${view}]`,
} as never;
const DETAIL_ID = 'D1';

function detail(over: Record<string, unknown> = {}) {
    return { ID: DETAIL_ID, ConversationID: CONVERSATION_ID, Status: 'In-Progress', Message: '', ...over };
}

/**
 * The record the reconciler loads and saves. Separate from the RunView projection on purpose: the
 * reconciler deliberately does NOT write the entity RunView returned, because that one carries the
 * system user and the conversation-detail permission gate refuses a non-owner.
 */
function writable(saveResult = true, loadedStatus = 'In-Progress') {
    const w = {
        ID: DETAIL_ID,
        Status: loadedStatus,
        Message: '',
        MarkServerAuthoredReply: vi.fn(),
        Load: vi.fn(async () => true),
        Save: vi.fn(async () => saveResult),
        LatestResult: { CompleteMessage: 'denied' },
    };
    writableStore.last = w;
    return w;
}

function script(details: unknown[], runs: unknown[], ownerId: string | null = 'OWNER-1', loadedStatus = 'In-Progress') {
    mockRunView.mockImplementation(async (...args: unknown[]) => {
        const params = args[0] as RunViewParams | undefined;
        if (!params) throw new Error('RunView called with no params');
        if (params.EntityName === 'MJ: Conversation Details') return { Success: true, Results: details };
        if (params.EntityName === 'MJ: AI Agent Runs') return { Success: true, Results: runs };
        if (params.EntityName === 'MJ: Conversations') {
            return { Success: true, Results: ownerId ? [{ ID: CONVERSATION_ID, UserID: ownerId }] : [] };
        }
        throw new Error(`unexpected entity ${params.EntityName}`);
    });
    mockGetEntityObject.mockImplementation(async () => writable(true, loadedStatus));
}

const longAgo = () => new Date(Date.now() - ORPHAN_DETAIL_GRACE_MS - 60_000).toISOString();
const justNow = () => new Date().toISOString();

describe('ReconcileOrphanedConversationDetails', () => {
    // Block body, NOT a concise arrow: `mockReset()` returns the mock, which is callable, and
    // vitest treats a function returned from beforeEach as a teardown hook — so a concise arrow
    // hands vitest the mock itself to invoke with no arguments after every test.
    beforeEach(() => {
        mockRunView.mockReset();
        mockGetEntityObject.mockReset();
        writableStore.last = null;
    });

    it('closes a detail whose run failed long ago', async () => {
        const d = detail();
        script([d], [{ ConversationDetailID: DETAIL_ID, Status: 'Failed', CompletedAt: longAgo(), ErrorMessage: 'watchdog force-fail' }]);

        const closed = await ReconcileOrphanedConversationDetails(PROVIDER, USER);

        expect(closed).toBe(1);
        expect(writableStore.last?.Status).toBe('Error');
        expect(writableStore.last?.Message).toBe('watchdog force-fail');
    });

    it('falls back to a failure marker only when the failed run carries no error text', async () => {
        script([detail()], [{ ConversationDetailID: DETAIL_ID, Status: 'Failed', CompletedAt: longAgo() }]);

        await ReconcileOrphanedConversationDetails(PROVIDER, USER);

        expect(writableStore.last?.Status).toBe('Error');
        expect(writableStore.last?.Message).toBe('❌ Failed');
    });

    it('marks a completed run as Complete, not Error', async () => {
        const d = detail();
        script([d], [{ ConversationDetailID: DETAIL_ID, Status: 'Completed', CompletedAt: longAgo() }]);

        await ReconcileOrphanedConversationDetails(PROVIDER, USER);

        expect(writableStore.last?.Status).toBe('Complete');
        // A successful run has no error to report, so an empty message stays empty rather than
        // carrying a failure marker that contradicts the status beside it.
        expect(writableStore.last?.Message).toBe('');
    });

    it('marks a run that ended awaiting the user\'s reply as Complete', async () => {
        // AwaitingFeedback is how a normal chat turn ends: the run succeeded and the agent's
        // reply is the message. A process that dies before closing the detail leaves exactly
        // this pair behind, and the stale-run sweep never touches it because it is not Running.
        script([detail()], [{ ConversationDetailID: DETAIL_ID, Status: 'AwaitingFeedback', CompletedAt: longAgo() }]);

        expect(await ReconcileOrphanedConversationDetails(PROVIDER, USER)).toBe(1);
        expect(writableStore.last?.Status).toBe('Complete');
        expect(writableStore.last?.Message).toBe('');
    });

    it('leaves a message alone while its run is parked on a workflow', async () => {
        // Paused means a task graph is still executing on the run's behalf.
        script([detail()], [{ ConversationDetailID: DETAIL_ID, Status: 'Paused', CompletedAt: null }]);

        expect(await ReconcileOrphanedConversationDetails(PROVIDER, USER)).toBe(0);
        expect(mockGetEntityObject).not.toHaveBeenCalled();
    });

    it('leaves a message alone while its run is still executing', async () => {
        const d = detail();
        script([d], [{ ConversationDetailID: DETAIL_ID, Status: 'Running', CompletedAt: null }]);

        expect(await ReconcileOrphanedConversationDetails(PROVIDER, USER)).toBe(0);
        expect(mockGetEntityObject).not.toHaveBeenCalled();
    });

    it('does not race the normal completion path inside the grace window', async () => {
        const d = detail();
        script([d], [{ ConversationDetailID: DETAIL_ID, Status: 'Completed', CompletedAt: justNow() }]);

        expect(await ReconcileOrphanedConversationDetails(PROVIDER, USER)).toBe(0);
        expect(mockGetEntityObject).not.toHaveBeenCalled();
    });

    it('leaves a message alone when no run exists yet', async () => {
        const d = detail();
        script([d], []);

        expect(await ReconcileOrphanedConversationDetails(PROVIDER, USER)).toBe(0);
        expect(mockGetEntityObject).not.toHaveBeenCalled();
    });

    it('judges a retried message on its newest attempt, not an older finished one', async () => {
        const d = detail();
        // DESC order: newest first. The newest attempt is still running.
        script([d], [
            { ConversationDetailID: DETAIL_ID, Status: 'Running', CompletedAt: null },
            { ConversationDetailID: DETAIL_ID, Status: 'Failed', CompletedAt: longAgo() },
        ]);

        expect(await ReconcileOrphanedConversationDetails(PROVIDER, USER)).toBe(0);
    });

    it('preserves an existing message rather than overwriting the answer', async () => {
        script([detail()], [{ ConversationDetailID: DETAIL_ID, Status: 'Completed', CompletedAt: longAgo() }]);
        mockGetEntityObject.mockImplementation(async () => {
            const w = writable();
            w.Message = 'the real answer';
            return w;
        });

        await ReconcileOrphanedConversationDetails(PROVIDER, USER);

        // The loaded record already carries the answer; only the status should change.
        expect(writableStore.last?.Message).toBe('the real answer');
        expect(writableStore.last?.Status).toBe('Complete');
    });

    it('reports a refused save without throwing', async () => {
        script([detail()], [{ ConversationDetailID: DETAIL_ID, Status: 'Failed', CompletedAt: longAgo() }]);
        mockGetEntityObject.mockImplementation(async () => writable(false));

        expect(await ReconcileOrphanedConversationDetails(PROVIDER, USER)).toBe(0);
    });

    it('writes as the conversation OWNER, never as the calling system user', async () => {
        // REGRESSION, found only by running it against real data. The permission gate on
        // MJ: Conversation Details refuses a non-owner and returns false with NO LatestResult, so
        // every save was silently rejected while the reconciler reported success-shaped logs. The
        // system user this pass runs as owns nothing, which is exactly who that gate stops.
        script([detail()], [{ ConversationDetailID: DETAIL_ID, Status: 'Failed', CompletedAt: longAgo() }]);

        await ReconcileOrphanedConversationDetails(PROVIDER, USER);

        expect(mockGetEntityObject).toHaveBeenCalledWith(
            'MJ: Conversation Details',
            expect.objectContaining({ ID: 'OWNER-1' })
        );
    });

    it('resolves the owner when the conversation spells the user ID in a different case', async () => {
        // The cached user is 'OWNER-1'; SQL Server and PostgreSQL disagree on UUID case, so the
        // conversation row may carry it lower-cased. The owner lookup must still find the user.
        script([detail()], [{ ConversationDetailID: DETAIL_ID, Status: 'Failed', CompletedAt: longAgo() }], 'owner-1');

        await ReconcileOrphanedConversationDetails(PROVIDER, USER);

        expect(mockGetEntityObject).toHaveBeenCalledWith(
            'MJ: Conversation Details',
            expect.objectContaining({ ID: 'OWNER-1' })
        );
    });

    it("marks the close as the server's write: the reply gate refuses an unmarked change to a reply's status", async () => {
        script([detail()], [{ ConversationDetailID: DETAIL_ID, Status: 'Failed', CompletedAt: longAgo() }]);

        await ReconcileOrphanedConversationDetails(PROVIDER, USER);

        expect(writableStore.last?.MarkServerAuthoredReply).toHaveBeenCalledOnce();
        expect(writableStore.last?.Save).toHaveBeenCalled();
    });

    it('leaves the detail alone when no owner can be resolved', async () => {
        script([detail()], [{ ConversationDetailID: DETAIL_ID, Status: 'Failed', CompletedAt: longAgo() }], null);

        expect(await ReconcileOrphanedConversationDetails(PROVIDER, USER)).toBe(0);
        expect(mockGetEntityObject).not.toHaveBeenCalled();
    });

    it('never throws out of a maintenance pass', async () => {
        mockRunView.mockImplementation(async () => { throw new Error('db down'); });

        await expect(ReconcileOrphanedConversationDetails(PROVIDER, USER)).resolves.toBe(0);
    });

    it('asks only for details that have a finished run, so stuck rows cannot fill the window', async () => {
        // Details with no run, or with a run still executing, are never closed here. Read without
        // this filter, 200 of them pin the oldest-first window and no closable orphan is reached.
        script([detail()], [{ ConversationDetailID: DETAIL_ID, Status: 'Failed', CompletedAt: longAgo() }]);

        await ReconcileOrphanedConversationDetails(PROVIDER, USER);

        const detailCall = mockRunView.mock.calls.find(
            c => (c[0] as RunViewParams).EntityName === 'MJ: Conversation Details'
        );
        expect((detailCall?.[0] as RunViewParams).ExtraFilter).toBe(
            "Status = 'In-Progress' AND Role = 'AI' AND ID IN (SELECT [ConversationDetailID] FROM [__mj].[vwAIAgentRuns] " +
            "WHERE [Status] IN ('Completed','AwaitingFeedback','Failed','Cancelled') AND [ParentRunID] IS NULL)"
        );
    });

    it('leaves a detail alone when something else closed it after the list query', async () => {
        // The normal completion path can close the row between our read and our write. Writing
        // anyway would stamp this pass's outcome over the one that actually happened.
        script(
            [detail()],
            [{ ConversationDetailID: DETAIL_ID, Status: 'Failed', CompletedAt: longAgo(), ErrorMessage: 'late' }],
            'OWNER-1',
            'Complete'
        );

        const closed = await ReconcileOrphanedConversationDetails(PROVIDER, USER);

        expect(closed).toBe(0);
        expect(writableStore.last?.Status).toBe('Complete');
        expect((writableStore.last?.Save as ReturnType<typeof vi.fn>)).not.toHaveBeenCalled();
    });

    it('does nothing when no message is in progress', async () => {
        script([], []);
        expect(await ReconcileOrphanedConversationDetails(PROVIDER, USER)).toBe(0);
    });

    it('ignores completed child sub-agent runs so a live root turn stays open', async () => {
        const d = detail();
        mockRunView.mockImplementation(async (...args: unknown[]) => {
            const params = args[0] as RunViewParams;
            if (params.EntityName === 'MJ: Conversation Details') {
                return { Success: true, Results: [d] };
            }
            if (params.EntityName === 'MJ: AI Agent Runs') {
                const filtersRootOnly = /ParentRunID\s+IS\s+NULL/i.test(params.ExtraFilter ?? '');
                const runs = filtersRootOnly
                    ? [{ ConversationDetailID: DETAIL_ID, Status: 'Running', CompletedAt: null, ParentRunID: null }]
                    : [
                          { ConversationDetailID: DETAIL_ID, Status: 'Completed', CompletedAt: longAgo(), ParentRunID: 'ROOT-RUN-1' },
                          { ConversationDetailID: DETAIL_ID, Status: 'Running', CompletedAt: null, ParentRunID: null },
                      ];
                return { Success: true, Results: runs };
            }
            if (params.EntityName === 'MJ: Conversations') {
                return { Success: true, Results: [{ ID: CONVERSATION_ID, UserID: 'OWNER-1' }] };
            }
            throw new Error(`unexpected entity ${params.EntityName}`);
        });
        mockGetEntityObject.mockImplementation(async () => writable());

        const closed = await ReconcileOrphanedConversationDetails(PROVIDER, USER);

        const detailCall = mockRunView.mock.calls.find(
            c => (c[0] as RunViewParams).EntityName === 'MJ: Conversation Details'
        );
        const runCall = mockRunView.mock.calls.find(
            c => (c[0] as RunViewParams).EntityName === 'MJ: AI Agent Runs'
        );
        expect((detailCall?.[0] as RunViewParams).ExtraFilter).toContain('AND [ParentRunID] IS NULL');
        expect((runCall?.[0] as RunViewParams).ExtraFilter).toMatch(/ParentRunID\s+IS\s+NULL/i);
        expect(closed).toBe(0);
        expect(mockGetEntityObject).not.toHaveBeenCalled();
    });

    it('passes BypassCache: true on every RunView query', async () => {
        script([detail()], [{ ConversationDetailID: DETAIL_ID, Status: 'Failed', CompletedAt: longAgo() }]);

        await ReconcileOrphanedConversationDetails(PROVIDER, USER);

        expect(mockRunView.mock.calls).toHaveLength(3);
        for (const [params] of mockRunView.mock.calls) {
            expect((params as RunViewParams).BypassCache, `${(params as RunViewParams).EntityName} must bypass cache`).toBe(true);
        }
    });

    it('matches ConversationDetailID and ConversationID case-insensitively across UUID casings', async () => {
        mockRunView.mockImplementation(async (...args: unknown[]) => {
            const params = args[0] as RunViewParams;
            if (params.EntityName === 'MJ: Conversation Details') {
                return { Success: true, Results: [detail({ ID: 'D1-UPPER', ConversationID: 'C1-UPPER' })] };
            }
            if (params.EntityName === 'MJ: AI Agent Runs') {
                return { Success: true, Results: [{ ConversationDetailID: 'd1-upper', Status: 'Completed', CompletedAt: longAgo() }] };
            }
            if (params.EntityName === 'MJ: Conversations') {
                return { Success: true, Results: [{ ID: 'c1-upper', UserID: 'OWNER-1' }] };
            }
            throw new Error(`unexpected entity ${params.EntityName}`);
        });
        mockGetEntityObject.mockImplementation(async () => writable());

        const closed = await ReconcileOrphanedConversationDetails(PROVIDER, USER);

        expect(closed).toBe(1);
    });

    it('skips an overlapping pass while another pass is already in flight for the same provider', async () => {
        let releaseFirst!: () => void;
        const gate = new Promise<void>(resolve => { releaseFirst = resolve; });
        mockRunView.mockImplementation(async (...args: unknown[]) => {
            const params = args[0] as RunViewParams;
            if (params.EntityName === 'MJ: Conversation Details') {
                await gate;
                return { Success: true, Results: [] };
            }
            return { Success: true, Results: [] };
        });

        const first = ReconcileOrphanedConversationDetails(PROVIDER, USER);
        const second = ReconcileOrphanedConversationDetails(PROVIDER, USER);

        let secondResolved = false;
        void second.then(() => { secondResolved = true; });
        await Promise.resolve();
        await Promise.resolve();

        releaseFirst();
        const [firstResult, secondResult] = await Promise.all([first, second]);

        expect(secondResolved).toBe(true);
        expect(firstResult).toBe(0);
        expect(secondResult).toBe(0);
        expect(mockRunView).toHaveBeenCalledTimes(1);
    });
});
