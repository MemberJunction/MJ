/**
 * Unit tests for `AgentRunner.lookupTargetPriorRunId` (#6719).
 *
 * Verifies that handoff target prior-run lookups:
 * - Set `BypassCache: true` on the `RunView` call so rapid multi-hop or back-to-back handoff
 *   turns never read stale cached runs.
 * - Use `MJAIAgentRunEntityExtended.BuildStoppedPredecessorFilter(...)` as `ExtraFilter` on both
 *   trunk and branched conversations.
 * - Return the predecessor run ID when the newest matching run settled normally, and return
 *   `undefined` when the newest matching run was stopped by the user (`Cancelled` / `User Request`)
 *   so a handoff target run never chains `lastRunId` to a user-stopped predecessor.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { RunView, type IMetadataProvider, type RunViewParams, type UserInfo } from '@memberjunction/core';
import { ConversationEngine, type ConversationBranchRow } from '@memberjunction/core-entities';
import { MJAIAgentRunEntityExtended } from '@memberjunction/ai-core-plus';
import { AgentRunner } from '../AgentRunner';

const USER = { ID: '00000000-0000-4000-8000-000000000001', Email: 'it@example.com' } as unknown as UserInfo;
const PROVIDER = { __tag: 'mock-provider' } as unknown as IMetadataProvider;
const CONV_ID = '00000000-0000-4000-8000-000000000010';
const BRANCH_ID = '00000000-0000-4000-8000-000000000020';
const TARGET_AGENT_ID = '00000000-0000-4000-8000-000000000102';
const PRIOR_RUN_ID = '00000000-0000-4000-8000-000000000501';

interface AgentRunnerLookupInternals {
    lookupTargetPriorRunId(
        conversationId: string,
        targetAgentId: string,
        branchId: string | null,
        contextUser: UserInfo | undefined,
        provider: IMetadataProvider
    ): Promise<string | undefined>;
}

function asLookupInternals(runner: AgentRunner): AgentRunnerLookupInternals {
    return runner as unknown as AgentRunnerLookupInternals;
}

describe('AgentRunner.lookupTargetPriorRunId', () => {
    afterEach(() => {
        vi.restoreAllMocks();
    });

    it('passes BypassCache: true and uses MJAIAgentRunEntityExtended.BuildStoppedPredecessorFilter on the branch path', async () => {
        const branches: ConversationBranchRow[] = [
            {
                ID: BRANCH_ID,
                ConversationID: CONV_ID,
                ParentBranchID: null,
                ForkFromSequence: 4,
            },
        ];
        const loadBranchesSpy = vi.spyOn(ConversationEngine, 'LoadBranchesFresh').mockResolvedValue(branches);
        const filterSpy = vi.spyOn(MJAIAgentRunEntityExtended, 'BuildStoppedPredecessorFilter');
        const runViewFn = vi.fn().mockResolvedValue({
            Success: true,
            Results: [{ ID: PRIOR_RUN_ID, Status: 'Completed', CancellationReason: null }],
        });
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: runViewFn,
        } as unknown as RunView);

        const runner = new AgentRunner(PROVIDER);
        const result = await asLookupInternals(runner).lookupTargetPriorRunId(
            CONV_ID,
            TARGET_AGENT_ID,
            BRANCH_ID,
            USER,
            PROVIDER
        );

        expect(result).toBe(PRIOR_RUN_ID);
        expect(loadBranchesSpy).toHaveBeenCalledWith(CONV_ID, USER, PROVIDER);
        expect(filterSpy).toHaveBeenCalledWith(CONV_ID, TARGET_AGENT_ID, BRANCH_ID, branches);

        const expectedFilter = MJAIAgentRunEntityExtended.BuildStoppedPredecessorFilter(
            CONV_ID,
            TARGET_AGENT_ID,
            BRANCH_ID,
            branches
        );
        expect(runViewFn).toHaveBeenCalledTimes(1);
        const [queryParams, queryUser] = runViewFn.mock.calls[0] as [RunViewParams, UserInfo];
        expect(queryUser).toBe(USER);
        expect(queryParams.EntityName).toBe('MJ: AI Agent Runs');
        expect(queryParams.BypassCache).toBe(true);
        expect(queryParams.ExtraFilter).toBe(expectedFilter);
        expect(queryParams.OrderBy).toBe('__mj_CreatedAt DESC');
        expect(queryParams.MaxRows).toBe(1);
        expect(queryParams.ResultType).toBe('simple');
        expect(queryParams.Fields).toEqual(expect.arrayContaining(['ID', 'Status', 'CancellationReason']));
    });

    it('skips LoadBranchesFresh on trunk (branchId === null) and still sets BypassCache: true with BuildStoppedPredecessorFilter', async () => {
        const loadBranchesSpy = vi.spyOn(ConversationEngine, 'LoadBranchesFresh');
        const filterSpy = vi.spyOn(MJAIAgentRunEntityExtended, 'BuildStoppedPredecessorFilter');
        const runViewFn = vi.fn().mockResolvedValue({
            Success: true,
            Results: [{ ID: PRIOR_RUN_ID, Status: 'AwaitingFeedback', CancellationReason: null }],
        });
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: runViewFn,
        } as unknown as RunView);

        const runner = new AgentRunner(PROVIDER);
        const result = await asLookupInternals(runner).lookupTargetPriorRunId(
            CONV_ID,
            TARGET_AGENT_ID,
            null,
            USER,
            PROVIDER
        );

        expect(result).toBe(PRIOR_RUN_ID);
        expect(loadBranchesSpy).not.toHaveBeenCalled();
        expect(filterSpy).toHaveBeenCalledWith(CONV_ID, TARGET_AGENT_ID, null, []);

        const [queryParams] = runViewFn.mock.calls[0] as [RunViewParams];
        expect(queryParams.BypassCache).toBe(true);
        expect(queryParams.ExtraFilter).toBe(
            MJAIAgentRunEntityExtended.BuildStoppedPredecessorFilter(CONV_ID, TARGET_AGENT_ID, null, [])
        );
    });

    it('returns undefined instead of chaining when the newest predecessor run was stopped by the user', async () => {
        const runViewFn = vi.fn().mockResolvedValue({
            Success: true,
            Results: [{ ID: PRIOR_RUN_ID, Status: 'Cancelled', CancellationReason: 'User Request' }],
        });
        vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({
            RunView: runViewFn,
        } as unknown as RunView);

        const runner = new AgentRunner(PROVIDER);
        const result = await asLookupInternals(runner).lookupTargetPriorRunId(
            CONV_ID,
            TARGET_AGENT_ID,
            null,
            USER,
            PROVIDER
        );

        expect(result).toBeUndefined();
    });

    it('returns undefined without querying when contextUser is missing', async () => {
        const fromProviderSpy = vi.spyOn(RunView, 'FromMetadataProvider');

        const runner = new AgentRunner(PROVIDER);
        const result = await asLookupInternals(runner).lookupTargetPriorRunId(
            CONV_ID,
            TARGET_AGENT_ID,
            null,
            undefined,
            PROVIDER
        );

        expect(result).toBeUndefined();
        expect(fromProviderSpy).not.toHaveBeenCalled();
    });
});
