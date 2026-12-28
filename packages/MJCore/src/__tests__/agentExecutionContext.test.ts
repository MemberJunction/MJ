import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
    AgentExecutionContext,
    SyncFallbackAgentExecutionContextTracker,
    type AgentExecutionContextFrame,
} from '../generic/agentExecutionContext';
import { ProviderBase } from '../generic/providerBase';
import type { UserInfo } from '../generic/securityInfo';

class TestDedupScopeProvider extends ProviderBase {
    public ReadDedupScope(user?: UserInfo): string | null {
        return this.ComputeRunViewDedupContextScope(user);
    }
    protected InternalRunView(): never { throw new Error('not implemented'); }
    protected InternalRunViews(): never { throw new Error('not implemented'); }
    protected InternalRunQuery(): never { throw new Error('not implemented'); }
    protected InternalRunQueries(): never { throw new Error('not implemented'); }
    public GetEntityObject(): never { throw new Error('not implemented'); }
    public ExecuteSQL(): never { throw new Error('not implemented'); }
    public CreateTransactionGroup(): never { throw new Error('not implemented'); }
    public GetDatasetByName(): never { throw new Error('not implemented'); }
    public GetDatasetStatusByName(): never { throw new Error('not implemented'); }
    public GetRecordDuplicates(): never { throw new Error('not implemented'); }
    public MergeRecords(): never { throw new Error('not implemented'); }
    public GetEntityRecordName(): never { throw new Error('not implemented'); }
    public GetEntityRecordNames(): never { throw new Error('not implemented'); }
    public GetRecordDependencies(): never { throw new Error('not implemented'); }
    public Refresh(): never { throw new Error('not implemented'); }
    public get ProviderType(): never { throw new Error('not implemented'); }
    public get LocalStorageProvider(): never { throw new Error('not implemented'); }
    public get FileSystemProvider(): never { throw new Error('not implemented'); }
    public get CurrentUser(): UserInfo { return { ID: '00000000-0000-4000-8000-000000000001' } as UserInfo; }
    protected GetCurrentUser(): never { throw new Error('not implemented'); }
    protected Load(): never { throw new Error('not implemented'); }
    protected Save(): never { throw new Error('not implemented'); }
    protected Delete(): never { throw new Error('not implemented'); }
    public GetRecordFavoriteStatus(): never { throw new Error('not implemented'); }
    public SetRecordFavoriteStatus(): never { throw new Error('not implemented'); }
    public GetRecordChanges(): never { throw new Error('not implemented'); }
}

const AGENT_A_ID = '91000000-0000-4000-8000-000000000001';
const AGENT_B_ID = '91000000-0000-4000-8000-000000000002';

describe('AgentExecutionContext', () => {
    const previousTracker = AgentExecutionContext.Instance.GetTracker();

    beforeEach(() => {
        AgentExecutionContext.Instance.SetTracker(new SyncFallbackAgentExecutionContextTracker());
    });

    afterEach(() => {
        AgentExecutionContext.Instance.SetTracker(previousTracker);
    });

    it('returns null outside an active agent run', () => {
        expect(AgentExecutionContext.Instance.GetCurrent()).toBeNull();
        expect(AgentExecutionContext.Instance.ActiveAgentID).toBeNull();
        expect(AgentExecutionContext.Instance.IsInsideAgentExecution).toBe(false);
    });

    it('rejects empty or whitespace AgentID', () => {
        expect(() =>
            AgentExecutionContext.Instance.Run({ AgentID: '   ' }, () => 'nope'),
        ).toThrow('AgentExecutionContext.Run requires a non-empty AgentID.');
    });

    it('binds normalized frozen frame across sync and async execution and cleans up on throw', async () => {
        const fakeUser = { ID: '31000000-0000-4000-8000-000000000001' } as UserInfo;
        let captured: AgentExecutionContextFrame | null = null;

        await AgentExecutionContext.Instance.Run(
            {
                AgentID: `  ${AGENT_A_ID}  `,
                AgentName: '  Sage  ',
                AgentRunID: '  run-1  ',
                ContextUser: fakeUser,
            },
            async () => {
                await Promise.resolve();
                captured = AgentExecutionContext.Instance.GetCurrent();
                expect(AgentExecutionContext.Instance.ActiveAgentID).toBe(AGENT_A_ID);
                expect(AgentExecutionContext.Instance.IsInsideAgentExecution).toBe(true);
            },
        );

        expect(captured).toEqual({
            AgentID: AGENT_A_ID,
            AgentName: 'Sage',
            AgentRunID: 'run-1',
            ContextUser: fakeUser,
            ParentAgentID: null,
        });
        expect(Object.isFrozen(captured)).toBe(true);
        expect(AgentExecutionContext.Instance.GetCurrent()).toBeNull();

        await expect(
            AgentExecutionContext.Instance.Run({ AgentID: AGENT_A_ID }, async () => {
                await Promise.resolve();
                throw new Error('boom');
            }),
        ).rejects.toThrow('boom');
        expect(AgentExecutionContext.Instance.GetCurrent()).toBeNull();
    });

    it('overrides active frame for nested sub-agents, records ParentAgentID, and restores outer frame', async () => {
        await AgentExecutionContext.Instance.Run({ AgentID: AGENT_A_ID, AgentName: 'Sage' }, async () => {
            expect(AgentExecutionContext.Instance.ActiveAgentID).toBe(AGENT_A_ID);

            await AgentExecutionContext.Instance.Run({ AgentID: AGENT_B_ID, AgentName: 'Pepper' }, async () => {
                await Promise.resolve();
                const current = AgentExecutionContext.Instance.GetCurrent();
                expect(current?.AgentID).toBe(AGENT_B_ID);
                expect(current?.AgentName).toBe('Pepper');
                expect(current?.ParentAgentID).toBe(AGENT_A_ID);
            });

            expect(AgentExecutionContext.Instance.ActiveAgentID).toBe(AGENT_A_ID);
            expect(AgentExecutionContext.Instance.GetCurrent()?.ParentAgentID).toBeNull();
        });
        expect(AgentExecutionContext.Instance.GetCurrent()).toBeNull();
    });

    it('masks enclosing agent context inside RunWithoutAgent and restores afterward', async () => {
        await AgentExecutionContext.Instance.Run({ AgentID: AGENT_A_ID }, async () => {
            expect(AgentExecutionContext.Instance.ActiveAgentID).toBe(AGENT_A_ID);
            const insideMasked = await AgentExecutionContext.Instance.RunWithoutAgent(async () => {
                await Promise.resolve();
                return AgentExecutionContext.Instance.GetCurrent();
            });
            expect(insideMasked).toBeNull();
            expect(AgentExecutionContext.Instance.ActiveAgentID).toBe(AGENT_A_ID);
        });
    });

    it('partitions ProviderBase.ComputeRunViewDedupContextScope by active AgentID so human and agent linger entries never collide', () => {
        const provider = new TestDedupScopeProvider();
        const user = { ID: '31000000-0000-4000-8000-000000000001' } as UserInfo;

        const humanScope = provider.ReadDedupScope(user);
        const agentAScope = AgentExecutionContext.Instance.Run({ AgentID: AGENT_A_ID.toUpperCase() }, () =>
            provider.ReadDedupScope(user),
        );
        const agentALowerScope = AgentExecutionContext.Instance.Run({ AgentID: AGENT_A_ID.toLowerCase() }, () =>
            provider.ReadDedupScope(user),
        );
        const agentBScope = AgentExecutionContext.Instance.Run({ AgentID: AGENT_B_ID }, () =>
            provider.ReadDedupScope(user),
        );

        expect(humanScope).toBe('');
        expect(agentAScope).toContain(`agent:${AGENT_A_ID.toLowerCase()}`);
        expect(agentAScope).toBe(agentALowerScope);
        expect(agentBScope).toContain(`agent:${AGENT_B_ID.toLowerCase()}`);
        expect(agentAScope).not.toBe(humanScope);
        expect(agentAScope).not.toBe(agentBScope);
    });
});
