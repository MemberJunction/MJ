import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import type { MJActionEntityExtended } from '@memberjunction/actions-base';
import { ActionEngineServer, BaseAction } from '@memberjunction/actions';
import { MJGlobal } from '@memberjunction/global';
import { CreateServerActionExecutionPolicy } from '../services/ActionExecutionPolicy.js';
import { TaskGraphActionRunner } from '../services/TaskGraphActionRunner.js';

const ACTION_ID = '11111111-1111-4111-8111-111111111111';
const NESTED_ACTION_ID = '22222222-2222-4222-8222-222222222222';
const TASK_ID = '33333333-3333-4333-8333-333333333333';
const USER_ID = '44444444-4444-4444-8444-444444444444';

const { checkDirectAuth, systemUser } = vi.hoisted(() => ({
    checkDirectAuth: vi.fn(),
    systemUser: { ID: '99999999-9999-4999-8999-999999999999', IsActive: true } as UserInfo,
}));

vi.mock('@memberjunction/actions-base', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/actions-base')>();
    return {
        ...actual,
        CheckActionRunAuthorization: checkDirectAuth,
    };
});

vi.mock('@memberjunction/generic-database-provider', async (importOriginal) => {
    const actual = await importOriginal<typeof import('@memberjunction/generic-database-provider')>();
    return {
        ...actual,
        UserCache: { Instance: { GetSystemUser: () => systemUser } },
    };
});

class WorkflowStepAction extends BaseAction {
    public static RunCount = 0;
    public static NestedResultCode: string | undefined;

    protected override async InternalRunAction(params: Parameters<BaseAction['InternalRunAction']>[0]) {
        WorkflowStepAction.RunCount++;
        const nestedTarget = params.Params.find(p => p.Name === 'NestedAction')?.Value as MJActionEntityExtended | undefined;
        if (nestedTarget) {
            const nested = await ActionEngineServer.Instance.RunAction({
                Action: nestedTarget,
                Provider: params.Provider,
                ContextUser: params.ContextUser,
                Params: [],
                Filters: [],
                SkipActionLog: true,
            });
            WorkflowStepAction.NestedResultCode = nested.ResultCode;
        }
        return { Success: true, ResultCode: 'SUCCESS', Message: 'workflow step completed' };
    }
}

describe('TaskGraphActionRunner + ActionExecutionPolicy integration', () => {
    const nonOwner = { ID: USER_ID, Type: 'User', IsOwner: false, IsActive: true, UserRoles: [] } as unknown as UserInfo;
    const taskProvider = {
        InstanceConnectionString: 'task-provider-conn',
        GetEntityObject: vi.fn(),
    } as unknown as IMetadataProvider;
    const stepAction = {
        ID: ACTION_ID,
        Name: 'Workflow Step Action',
        Type: 'Custom',
        Status: 'Active',
        DriverClass: '__TestTaskGraphPolicyStepAction',
        Params: [],
        ResultCodes: [],
    } as unknown as MJActionEntityExtended;
    const nestedAction = {
        ID: NESTED_ACTION_ID,
        Name: 'Nested Unauthorized Action',
        Type: 'Custom',
        Status: 'Active',
        DriverClass: '__TestTaskGraphPolicyStepAction',
        Params: [],
        ResultCodes: [],
    } as unknown as MJActionEntityExtended;

    let originalActions: MJActionEntityExtended[];

    beforeEach(() => {
        WorkflowStepAction.RunCount = 0;
        WorkflowStepAction.NestedResultCode = undefined;
        checkDirectAuth.mockReset().mockResolvedValue({ ActionID: ACTION_ID, Reason: 'denied for non-owner' });
        MJGlobal.Instance.ClassFactory.Register(BaseAction, WorkflowStepAction, '__TestTaskGraphPolicyStepAction', 1, true);

        const engine = ActionEngineServer.Instance;
        originalActions = [...(engine.Actions ?? [])];
        engine.SetExecutionPolicy(CreateServerActionExecutionPolicy());
        vi.spyOn(engine, 'Config').mockResolvedValue(undefined);
        vi.spyOn(engine as unknown as { StartActionLog: () => Promise<unknown> }, 'StartActionLog').mockResolvedValue({
            ID: 'log-1',
            IsSaved: true,
            LatestResult: { Success: true },
            Save: vi.fn().mockResolvedValue(true),
        });
        vi.spyOn(engine as unknown as { EndActionLog: () => Promise<unknown> }, 'EndActionLog').mockResolvedValue(null);
        Object.defineProperty(engine, 'Actions', {
            configurable: true,
            get: () => [stepAction, nestedAction],
        });
        vi.spyOn(engine, 'ActionParams', 'get').mockReturnValue([]);
        vi.spyOn(engine, 'ActionFilters', 'get').mockReturnValue([]);
        vi.spyOn(engine, 'ActionResultCodes', 'get').mockReturnValue([]);
        // resolveExecutionAction checks Base.ProviderToUse; match taskProvider via action cache.
        vi.spyOn(engine as unknown as { resolveExecutionAction: () => Promise<MJActionEntityExtended> }, 'resolveExecutionAction')
            .mockImplementation(async (candidate: MJActionEntityExtended) => candidate);
    });

    afterEach(() => {
        ActionEngineServer.Instance.SetExecutionPolicy({ Check: async () => null });
        vi.restoreAllMocks();
        Object.defineProperty(ActionEngineServer.Instance, 'Actions', {
            configurable: true,
            get: () => originalActions,
        });
    });

    it('passes params.Provider to ActionEngineServer.RunAction so a non-Owner workflow action step is authorized by ActionExecutionPolicy, while refusing unauthorized nested calls', async () => {
        const runner = new TaskGraphActionRunner();
        const result = await runner.RunActionForTask({
            TaskID: TASK_ID,
            ActionID: ACTION_ID,
            ContextUser: nonOwner,
            Provider: taskProvider,
            InputPayload: { NestedAction: nestedAction },
            DependencyOutputs: new Map(),
        });

        expect(result.Success).toBe(true);
        expect(WorkflowStepAction.RunCount).toBe(1);
        // The task delegation token was consumed by the step action, so an ungranted nested call must be refused.
        expect(WorkflowStepAction.NestedResultCode).toBe('ACTION_NOT_AUTHORIZED');
    });
});
