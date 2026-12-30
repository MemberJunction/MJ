import 'reflect-metadata';
import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('type-graphql', () => {
    const noopDecorator = () => () => undefined;
    return {
        Resolver: noopDecorator, Mutation: noopDecorator, Query: noopDecorator, Subscription: noopDecorator,
        ObjectType: noopDecorator, InputType: noopDecorator, Field: noopDecorator, Arg: noopDecorator,
        Args: noopDecorator, Ctx: noopDecorator, PubSub: noopDecorator, Root: noopDecorator,
        Directive: noopDecorator, Authorized: noopDecorator, UseMiddleware: noopDecorator,
        createUnionType: () => class {},
        AuthorizationError: class AuthorizationError extends Error {
            constructor(message?: string) {
                super(message);
                this.name = 'AuthorizationError';
            }
        },
        Float: class {}, Int: class {}, ID: class {},
    };
});

import {
    AuthorizationInfo,
    AuthorizationRoleInfo,
    EntityInfo,
    Metadata,
    RunView,
    UserInfo,
    UserRoleInfo,
    type DatabaseProviderBase,
    type IMetadataProvider,
    type RunViewParams,
    type RunViewResult,
} from '@memberjunction/core';
import { UserCache } from '@memberjunction/generic-database-provider';
import { ActionEngineServer, EntityActionEngineServer } from '@memberjunction/actions';
import { MJActionEntityExtended, MJEntityActionEntityExtended } from '@memberjunction/actions-base';
import { ActionResolver, type EntityActionInput } from '../resolvers/ActionResolver.js';
import type { AppContext, ProviderInfo, UserPayload } from '../types.js';

const ENTITY_A_ID = 'E1111111-1111-4111-8111-111111111111';
const ENTITY_B_ID = 'E2222222-2222-4222-8222-222222222222';
const ACTION_ID = 'A11C0000-0000-4000-8000-000000000201';
const ENTITY_ACTION_ID = 'EA000000-0000-4000-8000-000000000201';
const VIEW_A_ID = '55555555-5555-4555-8555-555555555551';
const VIEW_B_ID = '55555555-5555-4555-8555-555555555552';
const LIST_A_ID = '66666666-6666-4666-8666-666666666661';
const LIST_B_ID = '66666666-6666-4666-8666-666666666662';
const AUTH_ID = 'A11C0000-0000-4000-8000-0000000002A1';
const ALLOWED_ROLE_ID = 'A11C0000-0000-4000-8000-0000000002R1';
const DENIED_ROLE_ID = 'A11C0000-0000-4000-8000-0000000002R2';

const ENTITY_A = new EntityInfo({
    ID: ENTITY_A_ID,
    Name: 'Orders',
    SchemaName: 'dbo',
    BaseTable: 'Order',
    BaseView: 'vwOrders',
    Fields: [{ ID: 'f-a', EntityID: ENTITY_A_ID, Sequence: 1, Name: 'ID', Entity: 'Orders', Type: 'uniqueidentifier', IsPrimaryKey: true }],
});
const ENTITY_B = new EntityInfo({
    ID: ENTITY_B_ID,
    Name: 'Secrets',
    SchemaName: 'dbo',
    BaseTable: 'Secret',
    BaseView: 'vwSecrets',
    Fields: [{ ID: 'f-b', EntityID: ENTITY_B_ID, Sequence: 1, Name: 'ID', Entity: 'Secrets', Type: 'uniqueidentifier', IsPrimaryKey: true }],
});

const AUTH_INFO = new AuthorizationInfo({ ID: AUTH_ID, Name: 'Run Order Entity Action', IsActive: true });
const AUTH_GRANT = new AuthorizationRoleInfo({ ID: 'g1', AuthorizationID: AUTH_ID, RoleID: ALLOWED_ROLE_ID, Type: 'Allow' });

const makeUser = (id: string, type: 'User' | 'Owner', roleIDs: string[]): UserInfo =>
    new UserInfo(null, {
        ID: id,
        Name: id,
        Email: `${id}@example.com`,
        Type: type,
        UserRoles: roleIDs.map((RoleID) => new UserRoleInfo({ UserID: id, RoleID })),
    });

const ALLOWED_USER = makeUser('u-allowed', 'User', [ALLOWED_ROLE_ID]);
const DENIED_USER = makeUser('u-denied', 'User', [DENIED_ROLE_ID]);
const SYSTEM_USER = makeUser('u-system', 'Owner', []);

function makeEntityAction(overrides: Record<string, unknown> = {}): MJEntityActionEntityExtended {
    return {
        ID: ENTITY_ACTION_ID,
        ActionID: ACTION_ID,
        EntityID: ENTITY_A_ID,
        Status: 'Active',
        Params: [],
        Invocations: [
            { InvocationType: 'SingleRecord', Status: 'Active' },
            { InvocationType: 'View', Status: 'Active' },
            { InvocationType: 'AfterCreate', Status: 'Active' },
        ],
        ...overrides,
    } as unknown as MJEntityActionEntityExtended;
}

function makeAction(): MJActionEntityExtended {
    return {
        ID: ACTION_ID,
        Name: 'Process Order',
        Type: 'Custom',
        DriverClass: null,
    } as unknown as MJActionEntityExtended;
}

function makeContext(user: UserInfo): AppContext {
    const provider = {
        Entities: [ENTITY_A, ENTITY_B],
        EntityByName: (name: string) => [ENTITY_A, ENTITY_B].find((e) => e.Name === name),
        Authorizations: [AUTH_INFO],
        AuthorizationRoles: [AUTH_GRANT],
        GetEntityObject: vi.fn(async () => ({ InnerLoad: vi.fn(async () => true) })),
    } as unknown as IMetadataProvider & DatabaseProviderBase;
    const providers: ProviderInfo[] = [{ type: 'Read-Write', provider }];
    const userPayload: UserPayload = { email: user.Email, userRecord: user, sessionId: `sess-${user.ID}` };
    return { providers, userPayload } as AppContext;
}

describe('SEC-09: ActionResolver.RunEntityAction authorization & binding invariants', () => {
    let runEntityActionSpy: ReturnType<typeof vi.spyOn>;
    let entityActionsList: MJEntityActionEntityExtended[];

    beforeEach(() => {
        vi.restoreAllMocks();
        entityActionsList = [makeEntityAction()];
        vi.spyOn(EntityActionEngineServer.Instance, 'Config').mockResolvedValue(undefined);
        vi.spyOn(EntityActionEngineServer.Instance, 'EntityActions', 'get').mockImplementation(() => entityActionsList);
        vi.spyOn(EntityActionEngineServer.Instance, 'InvocationTypes', 'get').mockReturnValue([]);
        runEntityActionSpy = vi.spyOn(EntityActionEngineServer.Instance, 'RunEntityAction').mockResolvedValue({
            Success: true,
            Message: 'ran',
            Params: [],
            RunParams: null,
            LogEntry: null,
        });

        vi.spyOn(ActionEngineServer.Instance, 'Config').mockResolvedValue(undefined);
        vi.spyOn(ActionEngineServer.Instance, 'Actions', 'get').mockReturnValue([makeAction()]);
        vi.spyOn(ActionEngineServer.Instance, 'ActionParams', 'get').mockReturnValue([]);
        vi.spyOn(ActionEngineServer.Instance, 'ActionAuthorizesCaller').mockReturnValue(false);
        vi.spyOn(UserCache.prototype, 'GetSystemUser').mockReturnValue(SYSTEM_USER);
        vi.spyOn(Metadata, 'Provider', 'get').mockReturnValue({
            Authorizations: [AUTH_INFO],
            AuthorizationRoles: [AUTH_GRANT],
        } as unknown as IMetadataProvider);

        vi.spyOn(RunView.prototype, 'RunView').mockImplementation(async <T>(params: RunViewParams): Promise<RunViewResult<T>> => {
            if (params.EntityName === 'MJ: Action Authorizations') {
                return {
                    Success: true,
                    Results: [{ AuthorizationID: AUTH_ID }] as T[],
                    RowCount: 1,
                    TotalRowCount: 1,
                    ExecutionTime: 0,
                    ErrorMessage: '',
                    UserViewRunID: '',
                };
            }
            if (params.EntityName === 'MJ: User Views') {
                const isViewB = typeof params.ExtraFilter === 'string' && params.ExtraFilter.includes(VIEW_B_ID);
                return {
                    Success: true,
                    Results: [{ ID: isViewB ? VIEW_B_ID : VIEW_A_ID, EntityID: isViewB ? ENTITY_B_ID : ENTITY_A_ID }] as T[],
                    RowCount: 1,
                    TotalRowCount: 1,
                    ExecutionTime: 0,
                    ErrorMessage: '',
                    UserViewRunID: '',
                };
            }
            if (params.EntityName === 'MJ: Lists') {
                const isListB = typeof params.ExtraFilter === 'string' && params.ExtraFilter.includes(LIST_B_ID);
                return {
                    Success: true,
                    Results: [{ ID: isListB ? LIST_B_ID : LIST_A_ID, EntityID: isListB ? ENTITY_B_ID : ENTITY_A_ID }] as T[],
                    RowCount: 1,
                    TotalRowCount: 1,
                    ExecutionTime: 0,
                    ErrorMessage: '',
                    UserViewRunID: '',
                };
            }
            return {
                Success: true,
                Results: [] as T[],
                RowCount: 0,
                TotalRowCount: 0,
                ExecutionTime: 0,
                ErrorMessage: '',
                UserViewRunID: '',
            };
        });
    });

    it('refuses an unauthorized caller via EvaluateActionRunAuthorization', async () => {
        const input: EntityActionInput = {
            EntityActionID: ENTITY_ACTION_ID,
            InvocationType: 'SingleRecord',
            EntityName: 'Orders',
            PrimaryKey: { KeyValuePairs: [{ Key: 'ID', Value: '11111111-1111-4111-8111-111111111111' }] },
        };
        const res = await new ActionResolver().RunEntityAction(input, makeContext(DENIED_USER));

        expect(res.Success).toBe(false);
        expect(res.Message).toMatch(/Not authorized to run action/i);
        expect(runEntityActionSpy).not.toHaveBeenCalled();
    });

    it('refuses when EntityAction.Status is not Active', async () => {
        entityActionsList = [makeEntityAction({ Status: 'Disabled' })];
        const input: EntityActionInput = {
            EntityActionID: ENTITY_ACTION_ID,
            InvocationType: 'SingleRecord',
            EntityName: 'Orders',
        };
        const res = await new ActionResolver().RunEntityAction(input, makeContext(ALLOWED_USER));

        expect(res.Success).toBe(false);
        expect(res.Message).toMatch(/is not active/i);
        expect(runEntityActionSpy).not.toHaveBeenCalled();
    });

    it('refuses lifecycle InvocationTypes even when configured on the EntityAction', async () => {
        const input: EntityActionInput = {
            EntityActionID: ENTITY_ACTION_ID,
            InvocationType: 'AfterCreate',
            EntityName: 'Orders',
        };
        const res = await new ActionResolver().RunEntityAction(input, makeContext(ALLOWED_USER));

        expect(res.Success).toBe(false);
        expect(res.Message).toMatch(/lifecycle trigger/i);
        expect(runEntityActionSpy).not.toHaveBeenCalled();
    });

    it('refuses an InvocationType not actively configured on the EntityAction', async () => {
        const input: EntityActionInput = {
            EntityActionID: ENTITY_ACTION_ID,
            InvocationType: 'List',
            EntityName: 'Orders',
        };
        const res = await new ActionResolver().RunEntityAction(input, makeContext(ALLOWED_USER));

        expect(res.Success).toBe(false);
        expect(res.Message).toMatch(/not an active configured invocation type/i);
        expect(runEntityActionSpy).not.toHaveBeenCalled();
    });

    it('refuses when input.EntityName or input.EntityID does not match entityAction.EntityID', async () => {
        const input: EntityActionInput = {
            EntityActionID: ENTITY_ACTION_ID,
            InvocationType: 'SingleRecord',
            EntityName: 'Secrets',
            PrimaryKey: { KeyValuePairs: [{ Key: 'ID', Value: '11111111-1111-4111-8111-111111111111' }] },
        };
        const res = await new ActionResolver().RunEntityAction(input, makeContext(ALLOWED_USER));

        expect(res.Success).toBe(false);
        expect(res.Message).toMatch(/does not match the target entity/i);
        expect(runEntityActionSpy).not.toHaveBeenCalled();
    });

    it('refuses when input.ViewID belongs to a different entity than entityAction.EntityID', async () => {
        const input: EntityActionInput = {
            EntityActionID: ENTITY_ACTION_ID,
            InvocationType: 'View',
            ViewID: VIEW_B_ID,
        };
        const res = await new ActionResolver().RunEntityAction(input, makeContext(ALLOWED_USER));

        expect(res.Success).toBe(false);
        expect(res.Message).toMatch(/does not belong to the target entity/i);
        expect(runEntityActionSpy).not.toHaveBeenCalled();
    });

    it('refuses when input.ListID belongs to a different entity than entityAction.EntityID and allows matching ListID', async () => {
        entityActionsList = [
            makeEntityAction({
                Invocations: [
                    { InvocationType: 'SingleRecord', Status: 'Active' },
                    { InvocationType: 'View', Status: 'Active' },
                    { InvocationType: 'List', Status: 'Active' },
                ],
            }),
        ];

        const mismatched = await new ActionResolver().RunEntityAction(
            {
                EntityActionID: ENTITY_ACTION_ID,
                InvocationType: 'List',
                ListID: LIST_B_ID,
            },
            makeContext(ALLOWED_USER),
        );
        expect(mismatched.Success).toBe(false);
        expect(mismatched.Message).toMatch(/does not belong to the target entity/i);
        expect(runEntityActionSpy).not.toHaveBeenCalled();

        const matched = await new ActionResolver().RunEntityAction(
            {
                EntityActionID: ENTITY_ACTION_ID,
                InvocationType: 'List',
                ListID: LIST_A_ID,
            },
            makeContext(ALLOWED_USER),
        );
        expect(matched.Success).toBe(true);
        expect(runEntityActionSpy).toHaveBeenCalledTimes(1);
    });

    it('allows an authorized caller with Active binding, active non-lifecycle InvocationType, and matching ViewID', async () => {
        const input: EntityActionInput = {
            EntityActionID: ENTITY_ACTION_ID,
            InvocationType: 'View',
            ViewID: VIEW_A_ID,
        };
        const scopeChecks: Array<{ scopePath: string; resource: string }> = [];
        class SpyActionResolver extends ActionResolver {
            protected override async CheckAPIKeyScopeAuthorization(scopePath: string, resource: string): Promise<void> {
                scopeChecks.push({ scopePath, resource });
            }
        }
        const res = await new SpyActionResolver().RunEntityAction(input, makeContext(ALLOWED_USER));

        expect(res.Success).toBe(true);
        expect(runEntityActionSpy).toHaveBeenCalledTimes(1);
        expect(scopeChecks).toEqual([{ scopePath: 'action:execute', resource: ACTION_ID }]);
        expect(ActionEngineServer.Instance.Config).toHaveBeenCalledWith(false, SYSTEM_USER);
        expect(EntityActionEngineServer.Instance.Config).toHaveBeenCalledWith(false, SYSTEM_USER);
    });
});
