/**
 * Which actions the dispatcher runs for a graph's user: authorized ones, and ones bound to the agent
 * run or durable entity-action binding that submitted the graph.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { AuthorizationRoleType, RunView, type IMetadataProvider, type RunViewParams, type UserInfo } from '@memberjunction/core';
import { MJGlobal } from '@memberjunction/global';
import { AIAgentPermissionHelper } from '@memberjunction/ai-engine-base';
import type { MJTaskEntity } from '@memberjunction/core-entities';
import { TaskGraphDispatcher } from '../TaskGraphDispatcher';
import type { TaskActionRunner } from '../types';

const BOUND = '11111111-1111-4111-8111-111111111111';
const UNBOUND = '22222222-2222-4222-8222-222222222222';
const AGENT = '33333333-3333-4333-8333-333333333333';
const AGENT_RUN = '44444444-4444-4444-8444-444444444444';
const ENTITY_ACTION = '55555555-5555-4555-8555-555555555555';
const PARENT = '77777777-7777-4777-8777-777777777777';
const SUB_AGENT = '88888888-8888-4888-8888-888888888888';
const SUB_AGENT_RUN = '99999999-9999-4999-8999-999999999999';
const ROLE = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const GRANTED_AUTH = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

const DISPATCHER_USER = { ID: '00000000-0000-4000-8000-000000000001', Name: 'Dispatcher', Type: 'Owner' } as unknown as UserInfo;
const REGULAR_USER = { ID: '66666666-6666-4666-8666-666666666666', Name: 'Regular User', Type: 'User', IsActive: true, UserRoles: [{ RoleID: ROLE }] } as unknown as UserInfo;

type Outcome = { Success: boolean; ErrorMessage?: string };
type RunTaskBody = (task: MJTaskEntity, provider: IMetadataProvider, input: unknown, deps: Map<string, unknown>) => Promise<Outcome>;

/** `AGENT_RUN`, a run of `AGENT` (bound to `BOUND`), and its sub-agent run `SUB_AGENT_RUN` (bound to nothing). */
const AGENT_RUNS = [
    { ID: AGENT_RUN, AgentID: AGENT, UserID: REGULAR_USER.ID, ParentRunID: null },
    { ID: SUB_AGENT_RUN, AgentID: SUB_AGENT, UserID: REGULAR_USER.ID, ParentRunID: AGENT_RUN },
];

/** Answers every read the dispatcher makes; `actionAuths` supplies `MJ: Action Authorizations` rows. */
function stubReads(
    actionAuths: () => Array<{ ActionID: string; AuthorizationID: string }> = () => [],
): ReturnType<typeof vi.fn> {
    const answer = async (params: RunViewParams) => {
        const mentioned = (id: string) => (params.ExtraFilter ?? '').toLowerCase().includes(id.toLowerCase());
        switch (params.EntityName) {
            case 'MJ: Actions':
                return {
                    Success: true,
                    Results: [BOUND, UNBOUND].map((ID) => ({ ID, Name: ID === BOUND ? 'Bound' : 'Unbound', Type: 'Custom', DriverClass: null })),
                };
            case 'MJ: Action Authorizations':
                return { Success: true, Results: actionAuths().filter((r) => mentioned(r.ActionID)) };
            case 'MJ: AI Agent Runs':
                return { Success: true, Results: AGENT_RUNS.filter((r) => mentioned(r.ID)) };
            case 'MJ: AI Agent Actions':
                return { Success: true, Results: [{ AgentID: AGENT, ActionID: BOUND, Status: 'Active' }].filter((r) => mentioned(r.AgentID)) };
            case 'MJ: Entity Actions':
                return { Success: true, Results: [{ ID: ENTITY_ACTION, ActionID: BOUND, Status: 'Active', RunMode: 'Durable' }] };
            default:
                return { Success: true, Results: [] };
        }
    };
    const runViews = vi.fn(async (all: RunViewParams[]) => Promise.all(all.map(answer)));
    vi.spyOn(RunView, 'FromMetadataProvider').mockReturnValue({ RunView: vi.fn(answer), RunViews: runViews } as unknown as RunView);
    vi.spyOn(AIAgentPermissionHelper, 'HasPermission').mockResolvedValue(true);
    return runViews;
}

/** A provider whose `MJ: Tasks` parent row holds `metadata` and `agentRunID`. */
function providerWithParent(metadata: Record<string, unknown>, agentRunID: string | null = null): IMetadataProvider {
    const parent = { ID: PARENT, Load: vi.fn().mockResolvedValue(true), InputPayload: JSON.stringify(metadata), AgentRunID: agentRunID, SecurityEnvelope: null };
    return {
        Authorizations: [{ ID: GRANTED_AUTH, Name: 'Run Bound', IsActive: true, ParentID: null }],
        AuthorizationRoles: [{ AuthorizationID: GRANTED_AUTH, RoleID: ROLE, AuthorizationType: () => AuthorizationRoleType.Allow }],
        GetEntityObject: vi.fn().mockResolvedValue(parent),
    } as unknown as IMetadataProvider;
}

/** A dispatcher whose own user is `contextUser`, and whose user cache holds the graph's submitter, `REGULAR_USER`. */
function dispatcher(runner: TaskActionRunner, contextUser: UserInfo): RunTaskBody {
    (globalThis as Record<string, unknown>).___SINGLETON__UserCache = { Users: [REGULAR_USER] };
    const instance = new TaskGraphDispatcher(
        { CreateProvider: vi.fn() },
        { RunAgentForTask: vi.fn() },
        contextUser,
        { InstanceID: 'inst-authz' },
        undefined,
        undefined,
        runner,
    );
    const run = (instance as unknown as { runTaskBody: RunTaskBody }).runTaskBody;
    return (...args) => run.call(instance, ...args);
}

function actionRunner(): TaskActionRunner & { RunActionForTask: ReturnType<typeof vi.fn> } {
    return { EnforcesSecurityEnvelope: true, RunActionForTask: vi.fn().mockResolvedValue({ Success: true, Output: {} }) };
}

function actionTask(actionID: string): MJTaskEntity {
    return { ID: `T-${actionID.slice(0, 4)}`, Name: 'Step', ParentID: PARENT, ActionID: actionID, ConfigurationObject: null, SecurityEnvelope: null } as unknown as MJTaskEntity;
}

function loopTask(config: Record<string, unknown>, actionID: string = UNBOUND): MJTaskEntity {
    return { ID: 'T-loop', Name: 'Loop', ParentID: PARENT, ActionID: actionID, StepType: 'ForEach', ConfigurationObject: config, SecurityEnvelope: null } as unknown as MJTaskEntity;
}

function actionAuthorizationReads(runViews: ReturnType<typeof vi.fn>): number {
    return runViews.mock.calls.filter((call) =>
        (call[0] as RunViewParams[]).some((p) => p.EntityName === 'MJ: Action Authorizations'),
    ).length;
}

const submittedBy = (extra: Record<string, unknown> = {}) => ({ continuation: 'none', reinvokeDepth: 0, submittedByUserID: REGULAR_USER.ID, ...extra });

afterEach(() => {
    vi.restoreAllMocks();
    delete (globalThis as Record<string, unknown>).___SINGLETON__UserCache;
});

describe('TaskGraphDispatcher action run checks', () => {
    it('returns a failed result for an action without an authorization, reading as the dispatcher user', async () => {
        const runViews = stubReads();
        const runner = actionRunner();

        const result = await dispatcher(runner, DISPATCHER_USER)(actionTask(UNBOUND), providerWithParent(submittedBy()), {}, new Map());

        expect(runner.RunActionForTask).not.toHaveBeenCalled();
        expect(result.Success).toBe(false);
        expect(runViews).toHaveBeenCalled();
        expect(runViews.mock.calls.every((call) => call[1] === DISPATCHER_USER)).toBe(true);
    });

    it('runs an action bound to the submitting agent and refuses one that is not bound', async () => {
        stubReads();
        const runner = actionRunner();
        const run = dispatcher(runner, DISPATCHER_USER);
        const provider = providerWithParent(submittedBy({ submittedByAgentRunID: AGENT_RUN }), AGENT_RUN);

        const bound = await run(actionTask(BOUND), provider, {}, new Map());
        const unbound = await run(actionTask(UNBOUND), provider, {}, new Map());

        expect(bound.Success).toBe(true);
        expect(unbound.Success).toBe(false);
        expect(unbound.ErrorMessage).toContain(UNBOUND);
        expect(runner.RunActionForTask).toHaveBeenCalledTimes(1);
        expect(runner.RunActionForTask.mock.calls[0][0].ActionID).toBe(BOUND);
    });

    it('runs the action of the durable entity-action binding that submitted the graph and refuses any other action', async () => {
        stubReads();
        const runner = actionRunner();
        const run = dispatcher(runner, DISPATCHER_USER);
        const provider = providerWithParent(submittedBy({ submittedByEntityActionID: ENTITY_ACTION }));

        const bound = await run(actionTask(BOUND), provider, {}, new Map());
        const unbound = await run(actionTask(UNBOUND), provider, {}, new Map());

        expect(bound.Success).toBe(true);
        expect(unbound.Success).toBe(false);
        expect(runner.RunActionForTask).toHaveBeenCalledTimes(1);
        expect(runner.RunActionForTask.mock.calls[0][0].ActionID).toBe(BOUND);
    });

    it('returns a failed result when the populated user cache does not hold the graph submitter', async () => {
        stubReads(() => [{ ActionID: BOUND, AuthorizationID: GRANTED_AUTH }]);
        const runner = actionRunner();
        const run = dispatcher(runner, DISPATCHER_USER);
        (globalThis as Record<string, unknown>).___SINGLETON__UserCache = { Users: [DISPATCHER_USER] };

        const result = await run(actionTask(BOUND), providerWithParent(submittedBy()), {}, new Map());

        expect(runner.RunActionForTask).not.toHaveBeenCalled();
        expect(result.Success).toBe(false);
    });

    it('returns a failed result for a bound action when the graph submitter is inactive', async () => {
        stubReads();
        const runner = actionRunner();
        const run = dispatcher(runner, DISPATCHER_USER);
        (globalThis as Record<string, unknown>).___SINGLETON__UserCache = { Users: [{ ...REGULAR_USER, IsActive: false }] };

        const result = await run(actionTask(BOUND), providerWithParent(submittedBy({ submittedByEntityActionID: ENTITY_ACTION })), {}, new Map());

        expect(runner.RunActionForTask).not.toHaveBeenCalled();
        expect(result.Success).toBe(false);
    });

    it('returns a failed result when there is no user cache to find the graph submitter in', async () => {
        stubReads(() => [{ ActionID: BOUND, AuthorizationID: GRANTED_AUTH }]);
        const runner = actionRunner();
        const run = dispatcher(runner, DISPATCHER_USER);
        delete (globalThis as Record<string, unknown>).___SINGLETON__UserCache;

        const result = await run(actionTask(BOUND), providerWithParent(submittedBy()), {}, new Map());

        expect(runner.RunActionForTask).not.toHaveBeenCalled();
        expect(result.Success).toBe(false);
    });

    it('runs an action the submitter holds an authorization for', async () => {
        stubReads(() => [{ ActionID: BOUND, AuthorizationID: GRANTED_AUTH }]);
        const runner = actionRunner();

        const result = await dispatcher(runner, DISPATCHER_USER)(actionTask(BOUND), providerWithParent(submittedBy()), {}, new Map());

        expect(result.Success).toBe(true);
        expect(runner.RunActionForTask.mock.calls[0][0].ContextUser).toBe(REGULAR_USER);
    });

    it('runs an action that checks its caller itself as the graph submitter', async () => {
        stubReads();
        vi.spyOn(MJGlobal.Instance.ClassFactory, 'GetRegistration').mockImplementation(((_base: unknown, key?: string) =>
            key === 'Unbound' ? { SubClass: class { static readonly AuthorizesCaller = true; } } : null) as never);
        const runner = actionRunner();

        const result = await dispatcher(runner, DISPATCHER_USER)(actionTask(UNBOUND), providerWithParent(submittedBy()), {}, new Map());

        expect(result.Success).toBe(true);
        expect(runner.RunActionForTask).toHaveBeenCalledTimes(1);
        expect(runner.RunActionForTask.mock.calls[0][0].ContextUser).toBe(REGULAR_USER);
    });

    it('runs loop body actions as the graph submitter', async () => {
        stubReads(() => [{ ActionID: BOUND, AuthorizationID: GRANTED_AUTH }]);
        const runner = actionRunner();

        const result = await dispatcher(runner, DISPATCHER_USER)(
            loopTask({ forEach: { collectionPath: 'payload.items', action: { name: 'Bound', params: {} } } }, BOUND),
            providerWithParent(submittedBy()),
            { items: [1, 2] },
            new Map(),
        );

        expect(result.Success).toBe(true);
        expect(runner.RunActionForTask).toHaveBeenCalledTimes(2);
        expect(runner.RunActionForTask.mock.calls.every((call) => call[0].ContextUser === REGULAR_USER)).toBe(true);
    });

    it('runs a graph submitted by the dispatcher user as that user without a user cache', async () => {
        stubReads();
        const runner = actionRunner();
        const run = dispatcher(runner, DISPATCHER_USER);
        delete (globalThis as Record<string, unknown>).___SINGLETON__UserCache;

        const result = await run(actionTask(UNBOUND), providerWithParent(submittedBy({ submittedByUserID: DISPATCHER_USER.ID })), {}, new Map());

        expect(result.Success).toBe(true);
        expect(runner.RunActionForTask.mock.calls[0][0].ContextUser).toBe(DISPATCHER_USER);
    });

    it('returns a failed result and runs nothing when the graph record cannot be loaded', async () => {
        stubReads();
        const runner = actionRunner();
        const provider = providerWithParent(submittedBy());
        const parent = await provider.GetEntityObject('MJ: Tasks');
        vi.mocked(parent.Load).mockResolvedValue(false);

        const result = await dispatcher(runner, DISPATCHER_USER)(actionTask(BOUND), provider, {}, new Map());

        expect(runner.RunActionForTask).not.toHaveBeenCalled();
        expect(result.Success).toBe(false);
        expect(result.ErrorMessage).toContain(BOUND);
    });

    it('returns a failed result and runs nothing when reading the graph record throws', async () => {
        stubReads();
        const runner = actionRunner();
        const provider = providerWithParent(submittedBy());
        vi.mocked(provider.GetEntityObject).mockRejectedValue(new Error('connection reset'));

        const result = await dispatcher(runner, DISPATCHER_USER)(
            loopTask({ forEach: { collectionPath: 'payload.items', action: { name: 'Bound', params: {} } } }, BOUND),
            provider,
            { items: [1] },
            new Map(),
        );

        expect(runner.RunActionForTask).not.toHaveBeenCalled();
        expect(result.Success).toBe(false);
    });

    it('returns a failed result for a loop body action without an authorization', async () => {
        stubReads();
        const runner = actionRunner();

        const result = await dispatcher(runner, REGULAR_USER)(
            loopTask({ forEach: { collectionPath: 'payload.items', action: { name: 'Unbound', params: {} } } }),
            providerWithParent(submittedBy()),
            { items: [1] },
            new Map(),
        );

        expect(runner.RunActionForTask).not.toHaveBeenCalled();
        expect(result.Success).toBe(false);
    });

    it('runs an action bound to the agent of a parent run of the submitting run and refuses one bound to no agent in the chain', async () => {
        stubReads();
        const runner = actionRunner();
        const run = dispatcher(runner, DISPATCHER_USER);
        const provider = providerWithParent(submittedBy({ submittedByAgentRunID: SUB_AGENT_RUN }), SUB_AGENT_RUN);

        const bound = await run(actionTask(BOUND), provider, {}, new Map());
        const unbound = await run(actionTask(UNBOUND), provider, {}, new Map());

        expect(bound.Success).toBe(true);
        expect(unbound.Success).toBe(false);
        expect(unbound.ErrorMessage).toContain(UNBOUND);
        expect(runner.RunActionForTask).toHaveBeenCalledTimes(1);
        expect(runner.RunActionForTask.mock.calls[0][0].ActionID).toBe(BOUND);
    });

    it('reads action authorizations once across all iterations of a sequential loop', async () => {
        const runViews = stubReads(() => [{ ActionID: BOUND, AuthorizationID: GRANTED_AUTH }]);
        const runner = actionRunner();

        const result = await dispatcher(runner, DISPATCHER_USER)(
            loopTask({ forEach: { collectionPath: 'payload.items', action: { name: 'Bound', params: {} } } }, BOUND),
            providerWithParent(submittedBy()),
            { items: [1, 2, 3, 4] },
            new Map(),
        );

        expect(result.Success).toBe(true);
        expect(runner.RunActionForTask).toHaveBeenCalledTimes(4);
        expect(actionAuthorizationReads(runViews)).toBe(1);
    });

    it('reads action authorizations once across concurrent iterations of a parallel loop', async () => {
        const runViews = stubReads(() => [{ ActionID: BOUND, AuthorizationID: GRANTED_AUTH }]);
        const runner = actionRunner();

        const result = await dispatcher(runner, DISPATCHER_USER)(
            loopTask({ forEach: { collectionPath: 'payload.items', executionMode: 'parallel', action: { name: 'Bound', params: {} } } }, BOUND),
            providerWithParent(submittedBy()),
            { items: [1, 2, 3, 4] },
            new Map(),
        );

        expect(result.Success).toBe(true);
        expect(runner.RunActionForTask).toHaveBeenCalledTimes(4);
        expect(actionAuthorizationReads(runViews)).toBe(1);
    });

    it('reads action authorizations again on a later task dispatch', async () => {
        let granted = true;
        const runViews = stubReads(() => (granted ? [{ ActionID: BOUND, AuthorizationID: GRANTED_AUTH }] : []));
        const runner = actionRunner();
        const run = dispatcher(runner, DISPATCHER_USER);
        const provider = providerWithParent(submittedBy());

        const first = await run(actionTask(BOUND), provider, {}, new Map());
        granted = false;
        const second = await run(actionTask(BOUND), provider, {}, new Map());

        expect(first.Success).toBe(true);
        expect(second.Success).toBe(false);
        expect(runner.RunActionForTask).toHaveBeenCalledTimes(1);
        expect(actionAuthorizationReads(runViews)).toBe(2);
    });
});
