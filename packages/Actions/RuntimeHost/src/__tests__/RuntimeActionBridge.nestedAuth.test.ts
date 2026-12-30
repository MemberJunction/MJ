/**
 * End-to-end authorization boundary test for RuntimeActionBridge actions.Invoke:
 * - A stored, approved Runtime action (trustAllowedActionsAsNested: true) may invoke its
 *   reviewed allowedActions as trusted nested dispatches when already executing under an
 *   authorized outer action scope.
 * - An ad-hoc caller such as Execute Code (trustAllowedActionsAsNested unset/false) MUST
 *   always dispatch through RunAction so the active ActionExecutionPolicy checks every target
 *   action, refusing unauthorized actions with ACTION_NOT_AUTHORIZED.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { IMetadataProvider, UserInfo } from '@memberjunction/core';
import type { BridgeContext, MJActionEntityExtended } from '@memberjunction/actions-base';
import { ActionEngineServer, BaseAction, RunAsActionRoot } from '@memberjunction/actions';
import { MJGlobal } from '@memberjunction/global';
import { buildRuntimeActionBridgeHandlers } from '../RuntimeActionBridge';

const OUTER_RUNTIME_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const EXECUTE_CODE_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const RESTRICTED_ACTION_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';

class RestrictedTestAction extends BaseAction {
    public static RunCount = 0;
    protected override async InternalRunAction() {
        RestrictedTestAction.RunCount++;
        return { Success: true, ResultCode: 'SUCCESS', Message: 'ran restricted action' };
    }
}

describe('RuntimeActionBridge actions.Invoke end-to-end policy enforcement', () => {
    const endUser = { ID: '11111111-1111-4111-8111-111111111111', Type: 'User', Email: 'u@example.com', UserRoles: [] } as unknown as UserInfo;
    const storedActions = new Map<string, MJActionEntityExtended>();
    const provider = {
        GetEntityObject: async () => {
            let loaded: MJActionEntityExtended | undefined;
            return new Proxy({} as Record<string, unknown>, {
                get(_target, prop) {
                    if (prop === 'Load') {
                        return async (id: string) => {
                            loaded = storedActions.get(id.toLowerCase());
                            return !!loaded;
                        };
                    }
                    return loaded ? (loaded as unknown as Record<string | symbol, unknown>)[prop] : undefined;
                },
            });
        },
    } as unknown as IMetadataProvider;
    const restrictedAction = {
        ID: RESTRICTED_ACTION_ID,
        Name: 'Restricted Action',
        Type: 'Custom',
        Status: 'Active',
        DriverClass: '__TestRestrictedNestedAuthAction',
        Params: [],
        ResultCodes: [],
    } as unknown as MJActionEntityExtended;

    let originalActions: MJActionEntityExtended[];

    beforeEach(() => {
        RestrictedTestAction.RunCount = 0;
        storedActions.clear();
        storedActions.set(RESTRICTED_ACTION_ID.toLowerCase(), restrictedAction);
        MJGlobal.Instance.ClassFactory.Register(BaseAction, RestrictedTestAction, '__TestRestrictedNestedAuthAction', 1, true);
        const engine = ActionEngineServer.Instance;
        originalActions = [...(engine.Actions ?? [])];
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
            get: () => [restrictedAction],
        });
        // Config is stubbed above, so supply the result-code list the engine reads after each run.
        Object.defineProperty(engine, 'ActionResultCodes', { configurable: true, get: () => [] });
    });

    afterEach(() => {
        ActionEngineServer.Instance.SetExecutionPolicy({ Check: async () => null });
        vi.restoreAllMocks();
        Object.defineProperty(ActionEngineServer.Instance, 'Actions', {
            configurable: true,
            get: () => originalActions,
        });
        delete (ActionEngineServer.Instance as unknown as Record<string, unknown>).ActionResultCodes;
    });

    it('checks every action invoked through an ad-hoc bridge (Execute Code)', async () => {
        const policyCheck = vi.fn(async ({ ActionID }: { ActionID: string }) =>
            ActionID === EXECUTE_CODE_ID ? null : { ActionID, Reason: 'Action execution is not permitted.' }
        );
        ActionEngineServer.Instance.SetExecutionPolicy({ Check: policyCheck });

        const executeCodeBridge = buildRuntimeActionBridgeHandlers({
            action: { ID: EXECUTE_CODE_ID, Name: 'Execute Code' } as unknown as BridgeContext['action'],
            config: {
                permissions: {
                    allowedActions: [{ id: RESTRICTED_ACTION_ID, name: 'Restricted Action' }],
                    allowedAgents: [],
                    allowedEntities: [],
                },
            },
            contextUser: endUser,
            provider,
        });

        const result = await RunAsActionRoot(() =>
            executeCodeBridge['actions.Invoke']({ ActionName: 'Restricted Action', Params: {} })
        ) as { Success: boolean; ResultCode: string | null };

        expect(result.Success).toBe(false);
        expect(result.ResultCode).toBe('ACTION_NOT_AUTHORIZED');
        expect(policyCheck).toHaveBeenCalledWith(expect.objectContaining({ ActionID: RESTRICTED_ACTION_ID }));
        expect(RestrictedTestAction.RunCount).toBe(0);
    });

    it('allows a stored approved Runtime action to invoke its explicitly allowed action via RunNestedAction', async () => {
        const policyCheck = vi.fn(async ({ ActionID }: { ActionID: string }) =>
            ActionID === OUTER_RUNTIME_ID ? null : { ActionID, Reason: 'Action execution is not permitted.' }
        );
        ActionEngineServer.Instance.SetExecutionPolicy({ Check: policyCheck });

        class OuterApprovedRuntimeAction extends BaseAction {
            protected override async InternalRunAction() {
                const handlers = buildRuntimeActionBridgeHandlers({
                    action: { ID: OUTER_RUNTIME_ID, Name: 'Approved Runtime Action' } as unknown as BridgeContext['action'],
                    config: {
                        permissions: {
                            allowedActions: [{ id: RESTRICTED_ACTION_ID, name: 'Restricted Action' }],
                            allowedAgents: [],
                            allowedEntities: [],
                        },
                    },
                    contextUser: endUser,
                    provider,
                    trustAllowedActionsAsNested: true,
                });
                const nested = await handlers['actions.Invoke']({ ActionName: 'Restricted Action', Params: {} }) as {
                    Success: boolean;
                    ResultCode: string | null;
                };
                return { Success: nested.Success, ResultCode: nested.ResultCode ?? 'SUCCESS', Message: '' };
            }
        }
        MJGlobal.Instance.ClassFactory.Register(BaseAction, OuterApprovedRuntimeAction, '__TestOuterApprovedRuntimeAction', 1, true);

        const outerAction = {
            ID: OUTER_RUNTIME_ID,
            Name: 'Approved Runtime Action',
            Type: 'Custom',
            Status: 'Active',
            DriverClass: '__TestOuterApprovedRuntimeAction',
            Params: [],
            ResultCodes: [],
        } as unknown as MJActionEntityExtended;
        storedActions.set(OUTER_RUNTIME_ID.toLowerCase(), outerAction);

        const result = await RunAsActionRoot(() =>
            ActionEngineServer.Instance.RunAction({
                Action: outerAction,
                ContextUser: endUser,
                Provider: provider,
                Params: [],
                Filters: [],
                SkipActionLog: true,
            })
        );

        expect(result).toMatchObject({ Success: true });
        expect(RestrictedTestAction.RunCount).toBe(1);
    });
});
