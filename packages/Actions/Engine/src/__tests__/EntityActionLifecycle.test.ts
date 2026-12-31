/**
 * Entity action dispatch: the run-authorization check is skipped only for an invocation that the
 * provider's own lifecycle path registered in `LifecycleEntityInvocations`.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const { engine, bindings } = vi.hoisted(() => ({
    engine: {
        Config: vi.fn(),
        Actions: [{ ID: 'action-1', Params: [] }],
        ActionFilters: [],
        CheckRunAuthorization: vi.fn(),
        RunAction: vi.fn(),
    },
    bindings: [] as unknown[],
}));

vi.mock('@memberjunction/global', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@memberjunction/global')>()),
    RegisterClass: () => (target: Function) => target,
}));

vi.mock('@memberjunction/core', () => ({
    BaseEntity: class {},
    DatabaseProviderBase: class {},
    LogError: vi.fn(),
    Metadata: { Provider: {} },
    RunView: class {},
}));

vi.mock('@memberjunction/core-entities', () => ({}));

vi.mock('@memberjunction/actions-base', () => ({
    EntityActionEngineBase: { Instance: { GetActionsByEntityNameAndInvocationType: () => bindings } },
}));

vi.mock('../generic/ActionEngine', () => ({ ActionEngineServer: { Instance: engine } }));
vi.mock('../generic/ActionExecutionContext', () => ({ LifecycleDispatches: new WeakSet(), SameActionProvider: () => true }));

import { EntityActionInvocationSingleRecord, LifecycleEntityInvocations } from '../entity-actions/EntityActionInvocationTypes';
import type { EntityActionInvocationParams } from '@memberjunction/actions-base';

function invocation(): EntityActionInvocationParams {
    const entityAction = { ActionID: 'action-1', Params: [], Filters: [] };
    bindings.length = 0;
    bindings.push(entityAction);
    return {
        EntityAction: entityAction,
        InvocationType: { Name: 'AfterSave' },
        EntityObject: { EntityInfo: { Name: 'Customers' } },
        ContextUser: { ID: 'user-1' },
    } as unknown as EntityActionInvocationParams;
}

class TestInvocation extends EntityActionInvocationSingleRecord {
    public override async MapParams() {
        return [];
    }
}

describe('entity action lifecycle dispatch', () => {
    beforeEach(() => {
        engine.CheckRunAuthorization.mockReset().mockResolvedValue({ ActionID: 'action-1', Reason: 'denied' });
        engine.RunAction.mockReset().mockResolvedValue({ Success: true });
    });

    it('checks run authorization for an invocation the lifecycle path did not register', async () => {
        const result = await new TestInvocation().InvokeAction(invocation());

        expect(engine.CheckRunAuthorization).toHaveBeenCalledOnce();
        expect(result.Success).toBe(false);
        expect(engine.RunAction).not.toHaveBeenCalled();
    });

    it('runs a registered lifecycle invocation without the caller check', async () => {
        const params = invocation();
        LifecycleEntityInvocations.add(params);

        await new TestInvocation().InvokeAction(params);

        expect(engine.CheckRunAuthorization).not.toHaveBeenCalled();
        expect(engine.RunAction).toHaveBeenCalledOnce();
    });
});
